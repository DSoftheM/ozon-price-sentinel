import "./drive-sync.js";
import { compactProducts, productDigest } from "./compression.js";
import { productAlertsEnabled, averagePrice, shortName, getState, saveState, idFor, rubles, alertsReadyAt } from "./store.js";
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
    if (changes.settings.newValue?.checkHours !== changes.settings.oldValue?.checkHours) void setAlarm(changes.settings.newValue?.checkHours ?? 3);
  }
  if (area === "local" && changes.trash) void scheduleTrashCleanup();
});

chrome.runtime.onInstalled.addListener(async () => {
  await removeInvalidLegacyVariants();
  const { settings } = await getState();
  await setAlarm(settings.checkHours);
});
chrome.runtime.onStartup.addListener(async () => {
  await removeInvalidLegacyVariants();
  const { settings } = await getState();
  await setAlarm(settings.checkHours);
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "trash-expiry") void scheduleTrashCleanup();
  if (a.name === "price-alert-summary") void finishAlertBatch();
  if (a.name === "price-check") refreshAll();
  if (a.name.startsWith(closeAlarmPrefix))
    void closeBackgroundCheck(Number(a.name.slice(closeAlarmPrefix.length)));
});
chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL("dashboard.html");
  const [existing] = await chrome.tabs.query({ url });
  if (existing) await chrome.tabs.update(existing.id, { active: true });
  else await chrome.tabs.create({ url });
});
let pendingMessages = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === "DRIVE_SYNC") return;
  pendingMessages = pendingMessages.then(() => navigator.locks.request("sentinel-state", async () => {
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
      const { products, settings } = await getState();
      const summary = mergeOzonExport(message.rows, products);
      await chrome.storage.local.set({ products });
      await setAlarm(settings.checkHours);
      respond({ ok: true, ...summary });
      return;
    }
    if (message.type === "RESET_DATA") {
      if (sender.url !== chrome.runtime.getURL("options.html"))
        throw new Error("Open Settings to reset data");
      backgroundCheckQueue.length = 0;
      await chrome.storage.local.remove(["products", "trash"]);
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
      if (requested?.url?.startsWith("https://aliexpress.ru/") && requested.id !== message.product.variantId) {
        await closeBackgroundCheck(sender.tab.id);
        return;
      }
      const observation = applyBackgroundVariant(message.product, requested);
      if (requested) await closeBackgroundCheck(sender.tab.id);
      await record(observation, manualCheck === true || message.manualCheck === true);
      return;
    }
    if (message.type === "SOLD_OUT_WITHOUT_PRICE" || message.type === "CHECK_WITHOUT_PRICE") {
      await closeBackgroundCheck(sender.tab?.id);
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
    if (message.type === "SET_PURCHASED") {
      if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("dashboard.html")) throw Error("Open the dashboard");
      const { products = {} } = await chrome.storage.local.get("products");
      if (!Object.hasOwn(products, message.id) || typeof message.purchased !== "boolean") throw Error("Invalid purchase status");
      products[message.id].purchased = message.purchased;
      await chrome.storage.local.set({ products });
      respond({ ok: true });
      return;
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
      const { products } = await getState();
      const product = Object.hasOwn(products, message.id) && products[message.id];
      if (!product?.url) throw new Error("Product is no longer tracked");
      await openBackgroundCheck(product, true);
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

async function setAlarm(hours) {
  await chrome.alarms.clear("price-check");
  await chrome.alarms.create("price-check", {
    periodInMinutes: Math.max(30, Number(hours) * 60),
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
function record(product, manualCheck = false) {
  return navigator.locks.request("price-history-update", () => recordPrice(product, manualCheck));
}
async function recordPrice(product, manualCheck) {
  if (!product?.price || !product?.url) return;
  const s = await getState(),
    id = product.variantId || idFor(product.url),
    item = s.products[id];
  if (!item) return;
  const previous = item.price,
    history = item.history || [],
    now = Date.now();
  // Keep every observation, including an unchanged price: the dashboard is a check log,
  // not only a record of price movements.
  history.push({ price: product.price, at: now, ...(product.inStock === false ? { inStock: false } : {}) });
  const min = Math.min(...history.map((x) => x.price)),
    close = product.price <= min * (1 + s.settings.nearMinPercent / 100);
  const target = item.target ?? Math.round(product.price * 0.9);
  const targetHit = product.price <= target;
  const alertReadyAt = alertsReadyAt(item, s.settings, now);
  const alertsReady = productAlertsEnabled(item, now) && now >= alertReadyAt;
  const crossedTarget =
    alertsReady &&
    s.settings.alertTarget && targetHit &&
    (!item.targetAlerted || (previous && previous > item.target));
  const becameNearMin =
    alertsReady && s.settings.alertNearMin && close && (manualCheck || (!item.nearMinAlerted && history.length > 1));
  const cutoff = now - s.settings.historyDays * 86400000;
  s.products[id] = {
    ...item,
    ...product,
    id,
    notificationsEnabled: item.notificationsEnabled !== false,
    alertsPausedUntil: item.alertsPausedUntil ?? null,
    price: product.price,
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
  await chrome.storage.session.set({ latestPriceAlert: entries, latestPriceAlertAt: Date.now() });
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
    if (refreshesRunning || backgroundCheckQueue.length || activeBackgroundCheckTabs.size ||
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
let refreshesRunning = 0;
async function refreshAll(manualCheck = false) {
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
async function checkProducts(manualCheck = false) {
  const { products, settings } = await getState();
  for (const product of Object.values(products)) {
    try {
      const ali = product.url?.startsWith("https://aliexpress.ru/item/");
      const tabs = await chrome.tabs.query({
        url: ali ? new URL(product.url).origin + new URL(product.url).pathname + "*" : `https://www.ozon.ru/product/*${product.id}*`,
      });
      const tab = ali ? tabs.find(t => new URL(t.url).searchParams.get("sku_id") === new URL(product.url).searchParams.get("sku_id")) : tabs[0];
      if (tab) {
        await chrome.tabs.sendMessage(
          tab.id,
          product.variantId
            ? { type: "EXTRACT_VARIANT", product, manualCheck }
            : { type: "EXTRACT", manualCheck },
        ).catch(() => openBackgroundCheck(product, manualCheck));
        continue;
      }
      // Always retry items that have not received their first observation,
      // even if scheduled background checks are disabled.
      if (manualCheck || settings.backgroundChecks || !product.price)
        await openBackgroundCheck(product, manualCheck);
    } catch (_) {}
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
async function closeBackgroundCheck(tabId) {
  if (!tabId) return;
  if (!activeBackgroundCheckTabs.has(tabId) && !(await backgroundProduct(tabId))) return;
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
