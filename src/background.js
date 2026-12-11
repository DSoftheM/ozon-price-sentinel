import "./action-status.js";
import "./update-service.js";
import { archiveAlert, alertKeys, migrateLastAlert } from "./alert-history.js";
import "./drive-sync.js";
import { compactProducts, productDigest } from "./compression.js";
import { historyCutoff, DEFAULTS, productAlertsEnabled, averagePrice, shortName, getState, saveState, idFor, rubles, alertsReadyAt } from "./store.js";
import { mergeOzonExport } from "./import-ozon.js";

// Opening every linked SKU at once causes Ozon to defer or throttle some price
// widgets. Limit active product tabs according to the saved setting.
async function russianNotifications() {
  const { language } = await chrome.storage.local.get("language");
  return language !== "en";
}
const backgroundCheckQueue = [];
const activeBackgroundCheckTabs = new Set();
const closeAlarmPrefix = "close-price-check:";

function trashExpiry(months) {
  const date = new Date();
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return date.getTime();
}
async function scheduleTrashCleanup() {
  await navigator.locks.request("price-history-update", async () => {
    const { trash = {} } = await chrome.storage.local.get("trash");
    const now = Date.now();
    let next = Infinity;
    let changed = false;
    for (const [id, entry] of Object.entries(trash)) {
      if (entry?.expiresAt > now) next = Math.min(next, entry.expiresAt);
      else { delete trash[id]; changed = true; }
    }
    if (changed) await chrome.storage.local.set({ trash });
    if (Number.isFinite(next)) await chrome.alarms.create("trash-expiry", { when: next });
    else await chrome.alarms.clear("trash-expiry");
  });
}
scheduleTrashCleanup();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) {
    void runBackgroundCheckQueue();
    if (changes.settings.newValue?.checkHours !== changes.settings.oldValue?.checkHours) void migrateLastAlert();
void reconcilePriceSchedule().then(reconcileTabRetry);
  }
  if (area === "local" && (changes.headlessEnabled?.newValue || changes.settings?.newValue?.backgroundChecks === false))
    void chrome.storage.local.remove("tabRetry");
  if (area === "local" && changes.trash) void scheduleTrashCleanup();
});

chrome.runtime.onInstalled.addListener(removeInvalidLegacyVariants);
chrome.runtime.onStartup.addListener(async () => {
  await reconcilePriceSchedule();
  await removeInvalidLegacyVariants();
});
// Also restore a missing alarm whenever Chrome wakes the service worker.
void migrateLastAlert();
void reconcilePriceSchedule().then(reconcileTabRetry);
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "price-check-retry") void reconcileTabRetry();
  if (a.name === "trash-expiry") void scheduleTrashCleanup();
  if (a.name === "price-alert-summary") void finishAlertBatch();
  if (a.name === "price-check") void reconcilePriceSchedule(a.scheduledTime);
  if (a.name.startsWith(closeAlarmPrefix))
    void closeBackgroundCheck(Number(a.name.slice(closeAlarmPrefix.length)));
});
chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL("dashboard.html");
  const [existing] = await chrome.tabs.query({ url });
  if (existing) await chrome.tabs.update(existing.id, { active: true });
  else await chrome.tabs.create({ url });
});
// Machine-local opt-in. Credentials and browser profiles never enter Drive sync.
async function native(message) {
  const result = await chrome.runtime.sendNativeMessage("local.pricesentinel", message);
  if (!result?.ok) throw Error("Price Sentinel helper unavailable");
  return result;
}
async function configureHelper(enabled = true) {
  const {products,settings} = await getState();
  const {priceCheckSchedule} = await chrome.storage.local.get("priceCheckSchedule");
  const items = enabled ? Object.values(products).map(({id,url,variantId,variantUrl,variantLabel,variantValue}) =>
    ({id,url,variantId,variantUrl,variantLabel,variantValue})) : [];
  const interval = Math.max(30, Number(settings.checkHours)*60)*60000;
  const next = priceCheckSchedule?.interval === interval ? priceCheckSchedule.next : Date.now()+interval;
  return native({cmd:"config",enabled,items,auto:settings.backgroundChecks,limit:settings.backgroundTabLimit,interval,next});
}
async function headlessEnabled() {
  return (await chrome.storage.local.get("headlessEnabled")).headlessEnabled === true;
}
function profileSignInState(info) {
  if (!info.auth) return {};
  const missingProfileLogins = ["Ozon", "Wildberries", "AliExpress"].filter((_, i) => !info.auth[i]?.missed && info.auth[i]?.status === "out");
  return {missingProfileLogins};
}
async function pollHelper() {
  if (!await headlessEnabled()) return;
  await navigator.locks.request("sentinel-state", async ()=>{
    if (!await headlessEnabled()) return;
    const info=await native({cmd:"poll"});
    const {lastFullCheckStartedAt=0}=await chrome.storage.local.get("lastFullCheckStartedAt");
    await chrome.storage.local.set({...profileSignInState(info),helperProgress:info.progress||null,helperRetryAt:info.retryAt||null,helperNext:info.next, helperPending:info.pending,
      lastFullCheckStartedAt:Math.max(lastFullCheckStartedAt,info.last||0)});
    if(info.results.length){
      const {products}=await getState();
      if(!info.results.every(r=>r.manual) && !(await chrome.storage.session.get("alertBatch")).alertBatch)
        await chrome.storage.session.set({alertBatch:{}});
      for(const r of info.results){
        const item=products[r.id];
        if(!item || item.url!==r.url || r.at<item.createdAt) continue;
        if(!(r.price>0)){
          if(r.inStock===false)await markUnavailable(r.id,r.at);
          continue;
        }
        await navigator.locks.request("price-history-update",()=>recordPrice({url:item.url,variantId:item.variantId,price:r.price,inStock:r.inStock},r.manual,r.at,r.id));
      }
      await native({cmd:"ack",count:info.results.length});
    }
    if((await chrome.storage.session.get("alertBatch")).alertBatch){
      if(info.pending || info.results.length===100)
        await chrome.alarms.create("price-alert-summary",{when:Date.now()+60000});
      else await finishAlertBatch();
    }
    await chrome.storage.local.set({helperOffline:false});
    if(info.pending || info.results.length===100) {
      clearTimeout(pollTimer);
      pollTimer=setTimeout(syncResults,3500);
    }
  });
}
let polling=false, pollTimer;
async function syncResults(){
  if(polling)return;
  polling=true;
  try{await pollHelper();}catch{await chrome.storage.local.set({helperOffline:true});}
  finally{polling=false;}
}
async function startHelper(){
  if(!await headlessEnabled())return;
  if(!await chrome.alarms.get("helper-poll"))await chrome.alarms.create("helper-poll",{periodInMinutes:0.5});
  try{await configureHelper();await syncResults();}catch{await chrome.storage.local.set({helperOffline:true});}
}
void startHelper();
chrome.alarms.onAlarm.addListener(a=>{if(a.name==="helper-poll")void startHelper();});
let configTimer;
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=="local" || !(changes.products || changes.settings))return;
  clearTimeout(configTimer);
  configTimer=setTimeout(()=>void startHelper(),500);
});

let pendingMessages = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === "DRIVE_SYNC" || message.type === "CHECK_RELEASE") return;
  pendingMessages = pendingMessages.then(() => navigator.locks.request("sentinel-state", async () => {
    if (message.type === "CONTROL_CHECK") {
      if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("dashboard.html") ||
          !["pause","resume","cancel"].includes(message.action)) throw Error("Invalid check control");
      if (message.engine === "helper") {
        const info = await native({cmd:"control", action:message.action, started:message.started});
        if ((message.action === "cancel" && !info.progress?.cancelled) ||
            (message.action === "pause" && !info.progress?.paused)) throw Error("Update the checker");
        await chrome.storage.local.set({helperProgress:info.progress,helperPending:info.pending,helperRetryAt:info.retryAt||null});
        setTimeout(syncResults, 500);
      } else await controlTabCheck(message.action, message.started);
      respond({ok:true});
      return;
    }
    if (message.type === "HELPER") {
      if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("options.html")) throw Error("Settings only");
      if(message.cmd==="enable"){
        await configureHelper(message.enabled);
        await chrome.storage.local.set({headlessEnabled:message.enabled,helperOffline:false});
        if(message.enabled)void startHelper();
        else await chrome.alarms.clear("helper-poll");
      }
      const info = await native({cmd:["login","finishLogin","auth"].includes(message.cmd)?message.cmd:"status"});
      if (info.auth) await chrome.storage.local.set(profileSignInState(info));
      respond(info);
      return;
    }
    if (message.type === "OPEN_PRODUCT_CHART") {
      const { products } = await getState();
      if (!Object.hasOwn(products, message.id)) throw new Error("Unknown product");
      const dashboard = chrome.runtime.getURL("dashboard.html");
      const url = dashboard + "#chart=" + encodeURIComponent(message.id);
      const [existing] = await chrome.tabs.query({url: dashboard, windowId: sender.tab.windowId});
      if (existing) await chrome.tabs.update(existing.id, {url, active: true});
      else await chrome.tabs.create({url, windowId: sender.tab.windowId});
      respond({ok: true});
      return;
    }
    if (message.type === "COMPRESS_HISTORY") {
      if (sender.url !== chrome.runtime.getURL("options.html")) throw new Error("Open Settings to compress history");
      await navigator.locks.request("price-history-update", async () => {
        const { products = {} } = await chrome.storage.local.get("products");
        if (message.digest !== await productDigest(products)) throw new Error("Changed");
        const compact = compactProducts(products);
        if (compact.affected) await chrome.storage.local.set({ products: compact.products });
        respond({ ok: true, removed: compact.before - compact.after });
      });
      return;
    }
    if (message.type === "DELETE_OBSERVATION") {
      if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("dashboard.html"))
        throw new Error("Open the dashboard to delete an observation");
      const { products, settings } = await getState();
      const item = Object.hasOwn(products, message.id) && products[message.id];
      const index = item?.history?.findIndex(p => p.at === message.at && p.price === message.price);
      if (index == null || index < 0) {
        respond({ ok: false, missing: true });
        return;
      }
      item.history.splice(index, 1);
      const latest = item.history.at(-1);
      item.price = latest?.price ?? null;
      item.lastChecked = latest?.at ?? null;
      item.inStock = latest?.inStock ?? null;
      item.min = latest ? item.history.reduce((min, p) => Math.min(min, p.price), Infinity) : null;
      item.closeToMin = !!latest && item.price <= item.min * (1 + settings.nearMinPercent / 100);
      item.nearMinAlerted = !!item.nearMinAlerted && item.closeToMin;
      item.targetAlerted = !!item.targetAlerted && !!latest && item.price <= item.target;
      await chrome.storage.local.set({ products });
      respond({ ok: true });
      return;
    }
    if (message.type === "IMPORT_OZON") {
      if (sender.url !== chrome.runtime.getURL("options.html")) throw new Error("Open Settings to import");
      const { products } = await getState();
      const summary = mergeOzonExport(message.rows, products);
      await chrome.storage.local.set({ products });
      respond({ ok: true, ...summary });
      return;
    }
    if (message.type === "RESET_DATA") {
      if (sender.url !== chrome.runtime.getURL("options.html"))
        throw new Error("Open Settings to reset data");
      backgroundCheckQueue.length = 0;
      await migrateLastAlert();
      await chrome.storage.local.remove(["products", "trash", ...await alertKeys()]);
      respond({ ok: true });
      return;
    }
    if (message.type === "PRODUCT_SEEN") {
      const request = await backgroundProduct(sender.tab?.id);
      const { manualCheck, ...requestedProduct } = request || {};
      const requested = request ? requestedProduct : null;
      if (requested?.variantId && !requested.variantUrl && !message.product.variantId) {
        chrome.tabs.sendMessage(sender.tab.id, {
          type: "EXTRACT_VARIANT",
          product: requested,
        }).catch(() => closeBackgroundCheck(sender.tab.id));
        return;
      }
      if ((requested?.id?.startsWith("wb-") || requested?.url?.startsWith("https://aliexpress.ru/")) && requested.id !== message.product.variantId) {
        await closeBackgroundCheck(sender.tab.id,false,"variant");
        return;
      }
      const observation = applyBackgroundVariant(message.product, requested);
      const checkedId=requested?.id || observation.variantId || idFor(observation.url);
      if (requested) await closeBackgroundCheck(sender.tab.id,true);
      await chrome.alarms.clear("tab-progress:"+checkedId);
      await finishTab(checkedId,!observation.price,observation.inStock===false?"soldOut":"price");
      await record(observation, manualCheck === true || message.manualCheck === true);
      return;
    }
    if (message.type === "SOLD_OUT_WITHOUT_PRICE" || message.type === "CHECK_WITHOUT_PRICE") {
      if(message.type==="SOLD_OUT_WITHOUT_PRICE"){
        const request=await backgroundProduct(sender.tab?.id);
        const id=request?.id||message.id;
        if(id){
          await chrome.alarms.clear("tab-progress:"+id);
          await finishTab(id,false,"soldOut");
          await markUnavailable(id,Date.now());
        }
        if(request)await closeBackgroundCheck(sender.tab.id,true);
      }else await closeBackgroundCheck(sender.tab?.id,false,"price");
      return;
    }
    if (message.type === "IS_BACKGROUND_CHECK") {
      // Content scripts use this only to decide whether a price-less first render
      // should be retried. Regular product tabs must not create duplicate checks.
      respond({ active: Boolean(await backgroundProduct(sender.tab?.id)) });
    }
    if (message.type === "TRACK") {
      await track(message.product);
      respond({ ok: true });
    }
    if (message.type === "PRODUCT_ALERTS") {
      await navigator.locks.request("price-history-update", async () => {
        const { products, settings } = await getState();
        const item = products[message.id];
        if (!Object.hasOwn(products, message.id) || typeof message.enabled !== "boolean") throw new Error("Invalid product or setting");
        const days = message.days ?? settings.pauseDays;
        if (!message.enabled && !message.permanent && (!Number.isSafeInteger(days) || days < 1 || days > 3650)) throw new Error("Invalid pause duration");
        item.notificationsEnabled = message.enabled || !message.permanent;
        delete item.alertsPausedUntil;
        if (!message.enabled) {
          if (!message.permanent) item.alertsPausedUntil = Date.now() + days * 86400000;
          item.targetAlerted = false;
          item.nearMinAlerted = false;
        }
        await chrome.storage.local.set({ products });
      });
      respond({ ok: true });
      return;
    }
    if (message.type === "UNTRACK" || message.type === "RESTORE_PRODUCT") {
      await navigator.locks.request("price-history-update", async () => {
        const { products, settings } = await getState();
        const { trash = {} } = await chrome.storage.local.get("trash");
        const id = message.id;
        if (message.type === "UNTRACK") {
          if (!Object.hasOwn(products, id)) return;
          const months = Number(settings.trashMonths);
          trash[id] = { product: products[id], expiresAt: trashExpiry(Number.isInteger(months) && months > 0 && months <= 120 ? months : 6) };
          delete products[id];
        } else {
          if (!Object.hasOwn(trash, id) || trash[id].expiresAt <= Date.now()) throw new Error("Expired");
          if (Object.hasOwn(products, id)) throw new Error("Already tracked");
          products[id] = trash[id].product;
          delete trash[id];
        }
        await chrome.storage.local.set({ products, trash });
      });
      respond({ ok: true });
      return;
    }
    if (message.type === "SETTINGS") {
      const s = await getState();
      const settings = { ...s.settings, ...message.settings };
      await chrome.storage.local.set({ settings });
      respond({ ok: true });
    }
    if (message.type === "REFRESH_ONE") {
      const { products, settings } = await getState();
      const product = Object.hasOwn(products, message.id) && products[message.id];
      if (!product?.url) throw new Error("Product is no longer tracked");
      if(settings.singleUseHelper === true && await headlessEnabled()){
        await configureHelper();
        const run=await native({cmd:"run",id:product.id});
        await chrome.storage.local.set({helperProgress:run.progress||null});
        setTimeout(syncResults,3000);
      } else {
        if ((await chrome.storage.session.get("tabRun")).tabRun?.paused) throw Error("Resume the paused check first");
        await beginTabs([product.id]);await openBackgroundCheck(product, true);
      }
      respond({ ok: true });
      return;
    }
    if (message.type === "REFRESH") {
      await refreshAll(true);
      respond({ ok: true });
    }
    if (message.type === "TEST_NOTIFICATION") {
      const permission = await chrome.notifications.getPermissionLevel();
      if (permission !== "granted") {
        respond({
          ok: false,
          error: `Chrome notification permission is ${permission}`,
        });
        return;
      }
      await chrome.notifications.create(`ozon-test-${Date.now()}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon.png"),
        title: "Ozon Price Sentinel",
        message: await russianNotifications() ? "Проверка прошла успешно. Уведомления работают." : "Test alert received. Notifications are working.",
        priority: 2,
      });
      respond({ ok: true, message: "Test notification sent" });
    }
  })).catch((error) => respond({ ok: false, error: error.message }));
  return true;
});

async function reconcilePriceSchedule(firedAt) {
  const due = await navigator.locks.request("price-check-schedule", async () => {
    const { settings, priceCheckSchedule: saved, lastFullCheckStartedAt } =
      await chrome.storage.local.get(["settings", "priceCheckSchedule", "lastFullCheckStartedAt"]);
    const interval = Math.max(30, (Number(settings?.checkHours) || DEFAULTS.checkHours) * 60) * 60000;
    const alarm = await chrome.alarms.get("price-check");
    const now = Date.now();
    let next;
    if (saved?.interval === interval) next = saved.next;
    else if (saved) next = now + interval;
    else {
      // Migrate the previous periodic alarm, including checks missed before this update.
      next = lastFullCheckStartedAt ? lastFullCheckStartedAt + interval
        : firedAt ?? alarm?.scheduledTime;
      if (!Number.isFinite(next)) {
        const { products = {} } = await chrome.storage.local.get("products");
        next = Object.keys(products).length ? now : now + interval;
      }
    }
    const overdue = next <= now;
    if (overdue) next = now + interval;
    if (saved?.next !== next || saved.interval !== interval)
      await chrome.storage.local.set({ priceCheckSchedule: { next, interval } });
    if (alarm?.scheduledTime !== next || alarm.periodInMinutes)
      await chrome.alarms.create("price-check", { when: next });
    return overdue;
  });
  if (due && !await headlessEnabled()) await navigator.locks.request("sentinel-state",async()=>{
    if (!(await chrome.storage.session.get("tabRun")).tabRun?.paused) await refreshAll();
  });
}
async function removeInvalidLegacyVariants() {
  const state = await getState();
  let changed = false;
  for (const [id, product] of Object.entries(state.products)) {
    // These labels were created by the old over-broad product option matcher.
    const labelValue = String(product.variantLabel || "")
      .split(":")
      .map((part) => part.trim())
      .filter(Boolean)
      .at(-1);
    const variantValue = String(product.variantValue || labelValue || "")
      .replace(/[:,.].*$/, "")
      .trim();
    const isHeadingInsteadOfValue =
      /^(цвет|размер|вес товара|вес|объем|объём|вариант товара|вариант|материал|вкус|аромат|комплектация|модель)/i.test(
        variantValue,
      );
    if (
      /webDetailsSKU|webReviewsVariantMode|Артикул:|Все отзывы|Этот вариант товара/i.test(
        product.variantLabel || "",
      ) || isHeadingInsteadOfValue
    ) {
      delete state.products[id];
      changed = true;
    }
  }
  if (changed) await saveState(state);
}
// Also clean up as soon as the service worker starts, including an unpacked
// extension reload where Chrome may not emit an install/update event.
removeInvalidLegacyVariants().catch(() => {});
async function track(product) {
  const s = await getState();
  const id = product.variantId || idFor(product.url);
  const { trash = {} } = await chrome.storage.local.get("trash");
  const archived = trash[id];
  const old = s.products[id] ?? (archived?.expiresAt > Date.now() ? archived.product : null);
  s.products[id] = {
    ...old,
    ...product,
    id,
    target: old?.target ?? Math.round(product.price * 0.9),
    history: old?.history || [],
    createdAt: old?.createdAt || Date.now(),
  };
  if (archived) {
    delete trash[id];
    await chrome.storage.local.set({ products: s.products, trash });
  } else await saveState(s);
  await record(product);
}
async function markUnavailable(id, at) {
  await navigator.locks.request("price-history-update", async () => {
    const {products, settings} = await getState();
    const item = products[id];
    if (!Object.hasOwn(products, id)) return;
    const history = item.history || [];
    if (history.some(point => point.at === at)) return;
    const latest = !(item.lastChecked > at);
    // Offline helper results can arrive after a newer observation. Use only
    // a price that was already known at the time of the unavailable check.
    const price = latest && item.price > 0 ? item.price
      : history.findLast(point => point.at <= at && point.price > 0)?.price;
    if (price > 0) {
      history.push({at, price, inStock: false, carriedPrice: true});
      if (!latest) history.sort((a,b) => a.at - b.at);
      const cutoff = historyCutoff(settings, Date.now());
      item.history = history.filter(point => point.at >= cutoff);
    }
    if (latest) {
      item.lastChecked = at;
      item.inStock = false;
      item.nearMinAlerted = item.targetAlerted = false;
    }
    await chrome.storage.local.set({products});
  });
}
function record(product, manualCheck = false) {
  return navigator.locks.request("price-history-update", () => recordPrice(product, manualCheck));
}
async function recordPrice(product, manualCheck, observedAt, requestedId) {
  if (!product?.price || !product?.url) return;
  const s = await getState(),
    id = requestedId ?? (product.variantId || idFor(product.url)),
    item = s.products[id];
  if (!item) return;
  const previous = item.price,
    history = item.history || [],
    now = observedAt ?? Date.now();
  if(observedAt && history.some(x=>x.at===now))return;
  if(observedAt && now < item.lastChecked){
    history.push({price:product.price,at:now,...(product.inStock===false?{inStock:false}:{})});
    const cutoff=historyCutoff(s.settings,Date.now());
    item.history=history.filter(x=>x.at>=cutoff).sort((a,b)=>a.at-b.at);
    item.min=Math.min(...item.history.map(x=>x.price));
    item.closeToMin=item.price<=item.min*(1+s.settings.nearMinPercent/100);
    await saveState(s);
    return;
  }
  // Keep every observation, including an unchanged price: the dashboard is a check log,
  // not only a record of price movements.
  history.push({ price: product.price, at: now, ...(product.inStock === false ? { inStock: false } : {}) });
  const min = Math.min(...history.map((x) => x.price)),
    close = product.price <= min * (1 + s.settings.nearMinPercent / 100);
  const target = item.target ?? Math.round(product.price * 0.9);
  const targetHit = product.price <= target;
  const alertReadyAt = alertsReadyAt(item, s.settings, now);
  const alertsReady = product.inStock!==false && productAlertsEnabled(item, now) && now >= alertReadyAt;
  const crossedTarget =
    alertsReady &&
    s.settings.alertTarget && targetHit &&
    (!item.targetAlerted || (previous && previous > item.target));
  const becameNearMin =
    alertsReady && s.settings.alertNearMin && close && (manualCheck || (!item.nearMinAlerted && history.length > 1));
  const cutoff = historyCutoff(s.settings, now);
  s.products[id] = {
    ...item,
    ...product,
    id,
    notificationsEnabled: item.notificationsEnabled !== false,
    alertsPausedUntil: item.alertsPausedUntil ?? null,
    price: product.price,
    inStock: product.inStock ?? null,
    min,
    history: history.filter((x) => x.at >= cutoff),
    lastChecked: now,
    closeToMin: close,
    // Keep alert latches clear during the warm-up: a qualifying price can alert on
    // the first day the tracking period becomes eligible.
    target,
    targetAlerted: alertsReady ? targetHit : false,
    nearMinAlerted: alertsReady ? close : false,
  };
  await saveState(s);
  if (crossedTarget || becameNearMin) {
    const russian = await russianNotifications();
    const reason = crossedTarget
      ? (russian ? `Достигнута целевая цена: ${rubles(target)}` : `Target reached: ${rubles(target)}`)
      : (russian ? `В пределах ${s.settings.nearMinPercent}% от минимума` : `Within ${s.settings.nearMinPercent}% of record low`);
    const entry = { id, title: shortName(item.title, s.settings.nameLimit), price: product.price, average: averagePrice(s.products[id], s.settings.averageMode).mean, reason, url: item.url, min, target, targetHit: crossedTarget, nearLow: becameNearMin };
    await navigator.locks.request("price-alert-summary", async () => {
      const { alertBatch } = await chrome.storage.session.get("alertBatch");
      if (alertBatch) {
        alertBatch[id] = entry;
        await chrome.storage.session.set({ alertBatch });
      } else {
        await notifyPrices([entry], russian, s.settings.sound);
      }
    });
  }
}
async function notifyPrices(entries, russian, sound) {
  const lines = entries.map(entry => `${entry.title} · ${rubles(entry.price)} — ${entry.reason}`);
  await archiveAlert(entries);
  await chrome.notifications.create("ozon-price-summary", {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon.png"),
    title: russian ? `Ozon · Ценовые уведомления (${lines.length})` : `Ozon · Price alerts (${lines.length})`,
    message: lines.length === 1 ? lines[0] : entries.slice(0, 3).map(e => `${e.title} · ${rubles(e.price)}`).join("\n") + (entries.length > 3 ? `\n+${entries.length - 3}` : ""),
    priority: 2,
  });
  chrome.runtime.sendMessage({ type: "ALERT", sound }).catch(() => {});
}
chrome.notifications.onClicked.addListener(id => {
  if (id === "ozon-price-summary") chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html#price-alerts") });
});

async function finishAlertBatch() {
  await navigator.locks.request("price-alert-summary", async () => {
    const session = await chrome.storage.session.get(null);
    if (!session.alertBatch) return;
    const {headlessEnabled:enabled,helperPending}=await chrome.storage.local.get(["headlessEnabled","helperPending"]);
    if (session.tabRun?.paused || (enabled && helperPending) || refreshesRunning || backgroundCheckQueue.length || activeBackgroundCheckTabs.size ||
        Object.keys(session).some(key => key.startsWith("price-check-tab:"))) {
      await chrome.alarms.create("price-alert-summary", { when: Date.now() + 30000 });
      return;
    }
    const entries = Object.values(session.alertBatch);
    if (entries.length) {
      const { settings } = await getState();
      await notifyPrices(entries, await russianNotifications(), settings.sound);
    }
    await chrome.storage.session.remove("alertBatch");
  });
}
// A completed full check gets one retry window before the next full check.
async function reconcileTabRetry() {
  let retryIds;
  await navigator.locks.request("tab-retry", async () => {
    const {tabRetry, priceCheckSchedule, headlessEnabled, settings, products = {}} =
      await chrome.storage.local.get(["tabRetry", "priceCheckSchedule", "headlessEnabled", "settings", "products"]);
    if (!tabRetry) return;
    const now = Date.now();
    const deadline = Math.min(tabRetry.deadline, priceCheckSchedule?.next ?? Infinity);
    if (!headlessEnabled && settings?.backgroundChecks !== false && now < deadline) {
      const when = (tabRetry.finished + deadline) / 2;
      if (now < when) {
        await chrome.alarms.create("price-check-retry", {when});
        return;
      }
      retryIds = tabRetry.errors.filter(({id, at}) => products[id] && !(products[id].lastChecked >= at)).map(e => e.id);
    }
    await chrome.storage.local.remove("tabRetry");
  });
  if (retryIds?.length) await navigator.locks.request("sentinel-state",async()=>{
    if (!(await chrome.storage.session.get("tabRun")).tabRun?.paused) await checkProducts(false, new Set(retryIds));
  });
}
// Keep regular-tab progress across service-worker sleeps.
async function tabProgress(change) {
  await navigator.locks.request("tab-progress",async()=>{
    const {tabRun}=await chrome.storage.session.get("tabRun");
    const run=change(tabRun);
    if(!run)return;
    const done=run.total-run.waiting.length;
    const progress={paused:!!run.paused,started:run.started,total:run.total,done,failed:run.failed,errors:run.errors,unavailable:run.unavailable};
    if(done===run.total) {
      progress.finished=Date.now();
      const errors = run.errors?.filter(e => run.fullIds?.includes(e.id));
      if (errors?.length) {
        const {priceCheckSchedule} = await chrome.storage.local.get("priceCheckSchedule");
        if (priceCheckSchedule?.next > progress.finished) {
          await chrome.storage.local.set({tabRetry:{finished:progress.finished, deadline:priceCheckSchedule.next, errors}});
          await chrome.alarms.create("price-check-retry",{when:(progress.finished + priceCheckSchedule.next)/2});
        }
      }
    }
    await chrome.storage.session.set({tabRun:progress.finished?null:run,tabProgress:progress});
  });
}
function beginTabs(ids, full = false){
  return tabProgress(run=>{
    const next=run||{started:Date.now(),total:0,waiting:[],failed:0};
    if (full) next.fullIds = [...new Set([...(next.fullIds || []), ...ids])];
    for(const id of ids)if(!next.waiting.includes(id)){next.waiting.push(id);next.total++;}
    return next;
  });
}
async function controlTabCheck(action, started) {
  await navigator.locks.request("open-price-check-tabs", async () => {
    let waiting;
    await navigator.locks.request("tab-progress", async () => {
      const {tabRun, tabProgress} = await chrome.storage.session.get(["tabRun","tabProgress"]);
      if (!tabRun || tabRun.started !== started) throw Error("Check already finished");
      waiting = tabRun.waiting;
      if (action === "cancel") {
        backgroundCheckQueue.length = 0;
        await chrome.storage.session.set({tabRun:null, tabProgress:{...tabProgress,paused:false,cancelled:true,finished:Date.now()}});
      } else {
        if (!!tabRun.paused === (action === "pause")) return;
        tabRun.paused = action === "pause";
        if (tabRun.paused) {
          tabRun.parked = backgroundCheckQueue.splice(0).map(({id,manualCheck}) => ({id,manualCheck}));
        } else {
          const {products} = await getState();
          for (const {id,manualCheck} of tabRun.parked || []) {
            if (!waiting.includes(id)) continue;
            if (products[id]) backgroundCheckQueue.push({...products[id],manualCheck});
            else tabRun.waiting = tabRun.waiting.filter(item => item !== id);
          }
          delete tabRun.parked;
        }
        const finished = !tabRun.waiting.length;
        await chrome.storage.session.set({tabRun:finished ? null : tabRun,
          tabProgress:{...tabProgress, paused:tabRun.paused, total:tabProgress.done+tabRun.waiting.length,
            ...(finished ? {finished:Date.now()} : {})}});
      }
    });
    if (action === "cancel") {
      const session = await chrome.storage.session.get(null);
      await Promise.all(waiting.map(id=>chrome.alarms.clear("tab-progress:"+id)));
      for (const key of Object.keys(session).filter(key=>key.startsWith("price-check-tab:")))
        await closeBackgroundCheck(Number(key.slice("price-check-tab:".length)),true);
    }
  });
  if (action === "resume") void runBackgroundCheckQueue();
}
function finishTab(id,failed=false,reason="price"){
  return tabProgress(run=>{
    if(!run?.waiting.includes(id))return;
    run.waiting=run.waiting.filter(x=>x!==id);
    if(reason==="soldOut")(run.unavailable??=[]).push({id,at:Date.now(),reason});
    else if(failed){
      run.failed++;
      (run.errors??=[]).push({id,reason,at:Date.now()});
    }
    return run;
  });
}
chrome.alarms.onAlarm.addListener(a=>{
  if(a.name.startsWith("tab-progress:"))void finishTab(a.name.slice(13),true,"timeout");
});
let refreshesRunning = 0;
async function refreshAll(manualCheck = false) {
  if (!await headlessEnabled() && (await chrome.storage.session.get("tabRun")).tabRun?.paused) return;
  await chrome.storage.local.remove("tabRetry");
  if(await headlessEnabled()){
    await configureHelper();
    const run=await native({cmd:"run"});
    await chrome.storage.local.set({helperProgress:run.progress||null});
    await chrome.storage.local.set({lastFullCheckStartedAt:Date.now()});
    await chrome.storage.session.set({alertBatch:(await chrome.storage.session.get("alertBatch")).alertBatch||{}});
    await chrome.alarms.create("price-alert-summary",{when:Date.now()+60000});
    setTimeout(syncResults,3000);
    return;
  }
  refreshesRunning++;
  try {
    await chrome.storage.local.set({ lastFullCheckStartedAt: Date.now() });
    await navigator.locks.request("price-alert-summary", async () => {
      const { alertBatch = {} } = await chrome.storage.session.get("alertBatch");
      await chrome.storage.session.set({ alertBatch });
      await chrome.alarms.create("price-alert-summary", { when: Date.now() + 30000 });
    });
    await checkProducts(manualCheck);
  } finally {
    refreshesRunning--;
  }
}
async function checkProducts(manualCheck = false, retryIds = null) {
  const { products, settings } = await getState();
  if (retryIds && (!settings.backgroundChecks || await headlessEnabled())) return;
  const list=Object.values(products).filter(p => !retryIds || retryIds.has(p.id));
  const all=manualCheck || settings.backgroundChecks;
  if(all)await beginTabs(list.map(p=>p.id), !retryIds);
  for (const product of list) {
    try {
      const url = new URL(product.url);
      const option = product.id.startsWith("wb-") ? "size" : url.hostname === "aliexpress.ru" ? "sku_id" : null;
      const tabs = await chrome.tabs.query({
        url: option ? url.origin + url.pathname + "*" : `https://www.ozon.ru/product/*${product.id}*`,
      });
      const tab = option ? tabs.find(t => new URL(t.url).searchParams.get(option) === url.searchParams.get(option)) : tabs[0];
      if (tab) {
        if(!all)await beginTabs([product.id]);
        await chrome.alarms.create("tab-progress:"+product.id,{when:Date.now()+30000});
        await chrome.tabs.sendMessage(
          tab.id,
          product.variantId
            ? { type: "EXTRACT_VARIANT", product, manualCheck }
            : { type: "EXTRACT", manualCheck },
        ).catch(async()=>{
          await chrome.alarms.clear("tab-progress:"+product.id);
          await openBackgroundCheck(product,manualCheck);
        });
        continue;
      }
      // Always retry items that have not received their first observation,
      // even if scheduled background checks are disabled.
      if (all || !product.price){
        if(!all)await beginTabs([product.id]);
        await openBackgroundCheck(product, manualCheck);
      }
    } catch (_) {await finishTab(product.id,true,"tab");}
  }
}
async function openBackgroundCheck(product, manualCheck = false) {
  if (!product?.id || !product.url) return;
  const session = await chrome.storage.session.get(null);
  const existing = Object.entries(session).find(([key, entry]) =>
    key.startsWith("price-check-tab:") && entry.id === product.id);
  if (existing) {
    if (manualCheck) await chrome.storage.session.set({ [existing[0]]: { ...existing[1], manualCheck } });
    return;
  }
  const queued = backgroundCheckQueue.find(entry => entry.id === product.id);
  if (queued) {
    if (manualCheck) queued.manualCheck = true;
    return;
  }
  backgroundCheckQueue.push({ ...product, manualCheck });
  void runBackgroundCheckQueue();
}
function runBackgroundCheckQueue() {
  if (!backgroundCheckQueue.length) return;
  return navigator.locks.request("open-price-check-tabs", async () => {
    while (backgroundCheckQueue.length) {
      const { settings } = await chrome.storage.local.get("settings");
      const limit = Math.max(1, Math.min(10, Math.trunc(settings?.backgroundTabLimit) || 2));
      const session = await chrome.storage.session.get(null);
      if (session.tabRun?.paused) return;
      const openCount = Object.keys(session).filter(key => key.startsWith("price-check-tab:")).length;
      if (openCount >= limit) return;
      const product = backgroundCheckQueue.shift();
      let tabId;
      try {
        // A real inactive tab lets Ozon run its usual client-side pricing logic,
        // including the customer's logged-in/payment-method price.
        const tab = await chrome.tabs.create({ url: "about:blank", active: false });
        tabId = tab.id;
        activeBackgroundCheckTabs.add(tab.id);
        // Register before navigation, otherwise a fast page can report its price
        // before this worker knows which option it belongs to.
        await chrome.storage.session.set({ ["price-check-tab:" + tab.id]: product });
        await chrome.alarms.create(closeAlarmPrefix + tab.id, { when: Date.now() + 30000 });
        // Bound silent pages while the worker is awake. The alarm survives suspension.
        setTimeout(() => closeBackgroundCheck(tab.id), 10000);
        await chrome.tabs.update(tab.id, { url: product.url });
      } catch (_) {
        await finishTab(product.id,true,"tab");
        if (tabId != null) await closeBackgroundCheck(tabId);
      }
    }
  });
}
function applyBackgroundVariant(observed, requested) {
  return requested?.variantId
    ? requested.variantUrl
      ? {
          // Linked choices lead to their own Ozon product page. Keep that
          // page's title and URL, while carrying over the group/variant keys.
          ...requested,
          ...observed,
          variantId: requested.variantId,
          variantLabel: requested.variantLabel,
          variantValue: requested.variantValue,
          variantUrl: true,
          groupId: requested.groupId,
          groupTitle: requested.groupTitle,
          price: observed.price,
          image: observed.image || requested.image,
        }
      : {
          ...observed,
          ...requested,
          inStock: observed.inStock,
          price: observed.price,
          image: observed.image || requested.image,
        }
    : observed;
}
async function backgroundProduct(tabId) {
  if (!tabId) return null;
  const key = "price-check-tab:" + tabId;
  return (await chrome.storage.session.get(key))[key] || null;
}
async function closeBackgroundCheck(tabId,observed=false,reason="timeout") {
  if (!tabId) return;
  const entry=await backgroundProduct(tabId);
  if (!activeBackgroundCheckTabs.has(tabId) && !entry) return;
  if(entry && !observed)await finishTab(entry.id,true,reason);
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab) {
      await chrome.alarms.create(closeAlarmPrefix + tabId, { when: Date.now() + 30000 });
      return;
    }
  }
  await chrome.alarms.clear(closeAlarmPrefix + tabId);
  await chrome.storage.session.remove("price-check-tab:" + tabId);
  activeBackgroundCheckTabs.delete(tabId);
  void runBackgroundCheckQueue();
}
