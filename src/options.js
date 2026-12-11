import {watchSettingsWarnings} from "./settings-warning.js";
import {releases, downloadUrl, newer, updaterHost} from "./release-updates.js";
import { alertKeys, isAlertKey } from "./alert-history.js";
import { viewReady } from "./view-storage.js";
import { stateKeys, isViewKey } from "./sync-model.js";
await viewReady;
import "./instant-tip.js";
import { initLanguage, tr } from "./language.js";
import { normalizeSettings, getState, applyTheme, nameLimit, DEFAULTS } from "./store.js";

if (window.parent !== window) document.documentElement.classList.add("embedded");
await initLanguage();

const state = await getState();
const $ = (selector) => document.querySelector(selector);
watchSettingsWarnings($("#tab-profile"), $("#tab-drive"));
const settings = state.settings;

$("#trashMonths").value = settings.trashMonths;
async function renderTrash() {
  const { trash = {} } = await chrome.storage.local.get("trash");
  const rows = [];
  const entries = Object.entries(trash).filter(([,e])=>e?.expiresAt > Date.now())
    .sort(([,a],[,b])=>a.expiresAt-b.expiresAt);
  const date = new Intl.DateTimeFormat(document.documentElement.lang,{day:"numeric",month:"short",year:"numeric"});
  for (const [id, entry] of entries) {
    const row = document.createElement("div");
    row.className = "trash-row";
    const name = document.createElement("strong");
    name.textContent = entry.product.title || id;
    name.dataset.tip = name.textContent;
    const deadline = document.createElement("time");
    deadline.dateTime = new Date(entry.expiresAt).toISOString();
    deadline.textContent = date.format(entry.expiresAt);
    const button = document.createElement("button");
    button.className = "secondary";
    button.textContent = tr("Restore", "Восстановить");
    button.setAttribute("aria-label",button.textContent+" — "+name.textContent);
    row.append(name,deadline);
    button.onclick = async () => {
      const result = await chrome.runtime.sendMessage({ type: "RESTORE_PRODUCT", id });
      if (!result?.ok) alert(tr("Could not restore the product.", "Не удалось восстановить товар."));
      await renderTrash();
    };
    row.append(button);
    rows.push(row);
  }
  const header=document.createElement("div");
  header.className="trash-row trash-head";
  for(const label of [tr("Product","Товар")+" · "+rows.length,tr("Restore by","Восстановить до")]){
    const cell=document.createElement("span");
    cell.textContent=label;
    header.append(cell);
  }
  $("#trashList").replaceChildren(...(rows.length ? [header,...rows] : [tr("No deleted products.", "Корзина пуста.")]));
}
renderTrash();
document.addEventListener("languagechange", renderTrash);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.trash) renderTrash();
});
const averageStart = $("#averageStart");
const averageFull = $("#averageFull");
$("#averageMode").value = settings.averageMode === "checks" ? "checks" : "unique";
averageStart.value = settings.averageStart;
averageFull.value = settings.averageFull;
$("#horizontalLegend").checked = settings.horizontalLegend;
$("#axisMode").value = settings.axisMode;
$("#axisMinimum").value = settings.axisMinimum;
const updateAxisInput = () => { $("#axisMinimum").disabled = $("#axisMode").value !== "minimum"; };
$("#axisMode").onchange = updateAxisInput;
updateAxisInput();
applyTheme(settings.theme);
$("#theme").value = settings.theme;
$("#nameLimit").value = nameLimit(settings.nameLimit);
$("#threshold").value = settings.nearMinPercent;
$("#thresholdOut").value = `${settings.nearMinPercent}%`;
$("#pauseDays").value = settings.pauseDays;
$("#pauseDaysOut").value = $("#pauseDays").value;
$("#pauseDays").oninput = event => { $("#pauseDaysOut").value = event.target.value; };
$("#alertDelayDays").value = settings.alertDelayDays;
$("#backgroundTabLimit").value = settings.backgroundTabLimit;
$("#backgroundTabCount").value = $("#backgroundTabLimit").value;
$("#backgroundTabLimit").oninput = event => { $("#backgroundTabCount").value = event.target.value; };
$("#checkHours").value = settings.checkHours;
$("#historyDays").value = settings.historyDays;
$("#sound").checked = settings.sound;
$("#alertTarget").checked = settings.alertTarget;
$("#alertNearMin").checked = settings.alertNearMin;
$("#backgroundChecks").checked = settings.backgroundChecks;
$("#singleUseHelper").checked = !settings.singleUseHelper;

$("#threshold").oninput = (event) => {
  $("#thresholdOut").value = `${event.target.value}%`;
};
$("#theme").onchange = (event) => applyTheme(event.target.value);
const saveStatus = window.frameElement?.closest("#settingsDialog")?.querySelector("#saveStatus") ?? $("#saveStatus");
let saveNoticeTimer;
async function saveControl(control) {
  const key = control.id === "threshold" ? "nearMinPercent" : control.id;
  if (!Object.hasOwn(DEFAULTS, key)) return;
  const patch = {};
  if (control === averageStart || control === averageFull) {
    averageFull.min = Number(averageStart.value) + 1;
    if (!averageStart.reportValidity() || !averageFull.reportValidity()) return;
    patch.averageStart = averageStart.valueAsNumber;
    patch.averageFull = averageFull.valueAsNumber;
  } else {
    if (control.value === "" || !control.reportValidity()) return;
    if (control.type === "checkbox") patch[key] = key === "singleUseHelper" ? !control.checked : control.checked;
    else patch[key] = typeof DEFAULTS[key] === "number" ? Number(control.value) : control.value;
  }
  clearTimeout(saveNoticeTimer);
  try {
    const result = await chrome.runtime.sendMessage({type: "SETTINGS", settings: patch});
    if (!result?.ok) throw new Error();
    saveStatus.textContent = tr("Saved", "Сохранено");
    saveNoticeTimer = setTimeout(() => { saveStatus.textContent = ""; }, 1500);
  } catch {
    saveStatus.textContent = tr("Could not save settings", "Не удалось сохранить настройки");
  }
}
document.addEventListener("change", event => saveControl(event.target));
$("#test").onclick = async () => {
  try {
    const result = await chrome.runtime.sendMessage({
      type: "TEST_NOTIFICATION",
    });
    $("#saved").textContent = result?.ok
      ? tr("Test sent", "Тест отправлен")
      : `${tr("Test failed", "Ошибка проверки")}: ${result?.error || tr("no response from extension", "расширение не ответило")}`;
  } catch (error) {
    $("#saved").textContent = `${tr("Test failed", "Ошибка проверки")}: ${error.message}`;
  }
};
function downloadBackup(kind, data) {
  const exportedAt = new Date().toISOString();
  const backup = { version: 1, exportedAt, ...data };
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }),
  );
  link.download = `ozon-price-sentinel-${kind}-${exportedAt.slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}
$("#backupExport").onclick = async () => {
  const { products, settings } = await getState();
  const { trash = {} } = await chrome.storage.local.get("trash");
  const alertHistory = await chrome.storage.local.get(await alertKeys());
  downloadBackup("backup", { products, settings, trash, ...alertHistory });
};
$("#settingsExport").onclick = async () => {
  const { settings, language } = await chrome.storage.local.get(["settings", "language"]);
  downloadBackup("settings", { settings: normalizeSettings(settings), language: language ?? "ru" });
};
$("#resetData").onclick = async () => {
  if (!confirm(tr("Delete all tracked products, price and alert history, and targets? You can restore them only from a backup.", "Удалить все товары, историю цен и уведомлений, а также целевые цены? Для восстановления потребуется резервная копия."))) return;
  try {
    const result = await chrome.runtime.sendMessage({type: "RESET_DATA"});
    if (!result?.ok) throw new Error(result?.error || "No response");
    $("#saved").textContent = tr("Tracking data cleared", "Данные удалены");
  } catch (error) {
    $("#saved").textContent = `${tr("Reset failed", "Ошибка сброса")}: ${error.message}`;
  }
};
$("#backupImport").onchange = async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const backup = JSON.parse(await file.text());
    if (!backup.products && Object.values(backup).some(row => Array.isArray(row?.priceHistory))) {
      const result = await chrome.runtime.sendMessage({ type: "IMPORT_OZON", rows: backup });
      if (!result?.ok) throw new Error(result?.error || "Import failed");
      $("#saved").textContent = tr(`Tracking ${result.count} imported products (${result.observations} price observations).`, `Добавлено товаров: ${result.count}, проверок: ${result.observations}.`);
      return;
    }
    if (
      !backup ||
      typeof backup.products !== "object" ||
      typeof backup.settings !== "object"
    )
      throw new Error("Invalid backup");
    if (
      !confirm(
        tr("Import this backup? It will replace the current watchlist and history.", "Восстановить копию? Она заменит текущий список товаров и историю."),
      )
    )
      return;
    await navigator.locks.request("sentinel-state",()=>chrome.storage.local.set({
      ...Object.fromEntries(Object.entries(backup).filter(([key]) => stateKeys.includes(key) || isViewKey(key) || (isAlertKey(key) && Array.isArray(backup[key]) && backup[key].every(entry => typeof entry === "string" || (entry && typeof entry === "object"))))),
      products: backup.products,
      trash: backup.trash || {},
      settings: normalizeSettings(backup.settings),
    }));
    location.reload();
  } catch (_) {
    $("#saved").textContent = tr("Could not import this backup", "Не удалось импортировать файл");
  } finally {
    event.target.value = "";
  }
};

import { compactProducts, productDigest } from "./compression.js";
let previewVersion = 0;
let previewDigest;
async function previewCompression() {
  const version = ++previewVersion;
  if ($("#compression").hidden) return;
  const [state, total] = await Promise.all([
    chrome.storage.local.get(["products", "trash"]), chrome.storage.local.getBytesInUse(null),
  ]);
  const products = state.products || {};
  const plan = compactProducts(products);
  const digest = await productDigest(products);
  if (version !== previewVersion) return;
  previewDigest = digest;
  const jsonBytes = value => new Blob([JSON.stringify(value)]).size;
  const saved = jsonBytes(products) - jsonBytes(plan.products);
  const format = value => value.toLocaleString(document.documentElement.lang);
  const megabytes = new Intl.NumberFormat(document.documentElement.lang, { maximumSignificantDigits: 4 });
  const size = bytes => megabytes.format(bytes / 1_000_000) + tr(" MB", " МБ");
  const rows = [
    [tr("Tracked products", "Отслеживаемые товары"), Object.keys(products).length],
    [tr("In trash (excluded)", "В корзине (вне сжатия)"), Object.keys(state.trash || {}).length],
    [tr("Products affected", "Товаров для сжатия"), plan.affected],
    [tr("Price checks", "Замеры до → после"), format(plan.before) + " → " + format(plan.after)],
    [tr("Checks to remove", "Будет удалено замеров"), format(plan.before - plan.after)],
    [tr("Local storage before → after", "Локальное хранилище до → после"), size(total) + " → " + size(Math.max(0, total - saved))],
    [tr("Estimated space saved", "Освободится примерно"), size(saved) + " (" + (total ? saved / total : 0).toLocaleString(document.documentElement.lang, {style:"percent", maximumFractionDigits:1}) + ")"],
  ];
  $("#compressionStats").replaceChildren(...rows.map(([label, value]) => {
    const row = document.createElement("div");
    const amount = document.createElement("strong");
    amount.textContent = value;
    row.append(label, amount);
    return row;
  }));
  $("#prepareCompression").disabled = !plan.affected;
}
let hasUpdater = false;
const tabs = Array.from(document.querySelectorAll(".settings-tabs [role=tab]"));
function selectTab(active) {
  for (const tab of tabs) {
    const selected = tab === active;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
  }
  $("#compressionChoices").hidden = true;
  if(active.id==="tab-compression")previewCompression();
  if(active.id==="tab-updates") void renderUpdates(true);
  if(active.id==="tab-profile")void helperStatus();
  if(active.id==="tab-trash")void renderTrash();
  window.scrollTo(0,0);
}
for (const [index, tab] of tabs.entries()) {
  tab.onclick = () => selectTab(tab);
  tab.onkeydown = event => {
    const next = { ArrowUp: (index + tabs.length - 1) % tabs.length, ArrowDown: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    tabs[next].focus();
    selectTab(tabs[next]);
  };
}
document.addEventListener("languagechange", previewCompression);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && !$("#compression").hidden) previewCompression();
});
let approvedDigest;
$("#prepareCompression").onclick = () => {
  approvedDigest = previewDigest;
  $("#compressionStatus").textContent = "";
  $("#compressionChoices").hidden = false;
};
$("#cancelCompress").onclick = () => { $("#compressionChoices").hidden = true; };
async function compress(withBackup) {
  $("#compressionChoices").hidden = true;
  $("#prepareCompression").disabled = true;
  try {
    if (withBackup) {
      const { products = {}, settings = {}, trash = {} } = await chrome.storage.local.get(["products", "settings", "trash"]);
      if (await productDigest(products) !== approvedDigest) throw new Error("Changed");
      const alertHistory = await chrome.storage.local.get(await alertKeys());
      downloadBackup("backup", { products, settings: normalizeSettings(settings), trash, ...alertHistory });
    }
    const result = await chrome.runtime.sendMessage({type: "COMPRESS_HISTORY", digest: approvedDigest});
    if (!result?.ok) throw new Error(result?.error);
    $("#compressionStatus").textContent = tr("Checks removed: ", "Удалено замеров: ") + result.removed;
  } catch (error) {
    $("#compressionStatus").textContent = error.message === "Changed"
      ? tr("History changed. Review the updated preview.", "История изменилась. Проверьте обновлённый расчёт.")
      : tr("Could not compress history.", "Не удалось сжать историю.");
  } finally {
    await previewCompression();
  }
}
$("#backupCompress").onclick = () => compress(true);
$("#justCompress").onclick = () => compress(false);

async function renderDrive() {
  const {driveConfig,driveLastSuccess,driveError}=await chrome.storage.local.get(["driveConfig","driveLastSuccess","driveError"]);
  $("#driveInfo").textContent=tr("Sync products, history and preferences between computers. The five latest backups per device are retained.",
    "Обменивайтесь товарами, историей цен и настройками между компьютерами. Для каждого устройства сохраняются пять последних копий.");
  $("#driveApiLink").textContent = tr("Enable Google Drive API", "Включите Google Drive API");
  $("#driveProjectHint").textContent = tr(" in your Google Cloud project. Keep this project selected for the following steps.", " в своём проекте Google Cloud. Остальные шаги выполните в том же проекте.");
  $("#driveConsentHint").textContent = tr("If Google Auth Platform asks you to get started, enter Ozon Price Sentinel and your email. For a personal Gmail account, select External. In Testing mode, add your email under Audience → Test users → Add users.",
    "Если Google Auth Platform предлагает Get started, укажите название Ozon Price Sentinel и свою почту. Для личного Gmail выберите External. В режиме Testing добавьте свою почту через Audience → Test users → Add users.");
  $("#driveCreateLink").textContent = tr("Open the OAuth client form", "Откройте форму создания OAuth-клиента");
  $("#driveTypeHint").textContent = tr(". Under Application type select Web application. Enter Ozon Price Sentinel under Name.", ". В поле Application type выберите Web application («Веб-приложение»). В поле Name введите Ozon Price Sentinel.");
  $("#driveRedirectHint").textContent = tr("Under Authorized redirect URIs, click Add URI and paste this exact address:", "В разделе Authorized redirect URIs нажмите Add URI и вставьте этот адрес целиком:");
  $("#driveIdHint").textContent = tr("Click Create, copy the Client ID into the field below, then click Connect Google Drive. Use the same Client ID on your other computers.", "Нажмите Create. Скопируйте Client ID в поле ниже и нажмите «Подключить Google Диск». На других компьютерах используйте тот же Client ID.");
  $("#driveRedirect").textContent=chrome.identity.getRedirectURL("drive");
  if(driveConfig) $("#driveClient").value=driveConfig.client;
  $("#clientEntry").hidden=!!driveConfig;
  $("#connectedClient").hidden=!driveConfig;
  $("#connectedClient code").textContent=driveConfig?.client || "";
  $("#copyClient").ariaLabel=$("#copyClient").dataset.tip=tr("Copy client ID","Скопировать ID");
  $("#driveNow").hidden=$("#driveVersions").hidden=$("#driveDisconnect").hidden=!driveConfig;
  $("#driveSetup").hidden=!!driveConfig;
  $("#driveConnect").hidden=!!driveConfig && !driveError;
  $("#driveConnect").textContent=driveConfig ? tr("Sign in again","Войти снова") : tr("Connect Google Drive","Подключить Google Диск");
  $("#driveNow").textContent=tr("Sync now","Синхронизировать сейчас");
  $("#driveDisconnect").textContent=tr("Disconnect","Отключить");
  $("#driveVersions").textContent=tr("Download earlier backups","Скачать предыдущие копии");
  $("#driveStatus").dataset.state=driveError ? "error" : driveConfig && driveLastSuccess ? "ok" : "";
  const status=driveConfig && !driveError ? (driveLastSuccess?tr("Connected","Подключено"):tr("Waiting for first sync","Ожидается первая синхронизация")):"";
  $("#driveStatus").textContent=[status,driveConfig?.email,driveLastSuccess && tr("Last sync · ","Последняя синхронизация · ")+new Date(driveLastSuccess).toLocaleString(document.documentElement.lang),driveError].filter(Boolean).join(" · ");
}
async function driveAction(action,extra={}) {
  const controls=[...$("#drive").querySelectorAll("button")];
  controls.forEach(b=>b.disabled=true);
  $("#driveStatus").dataset.state="";
  $("#driveStatus").textContent=tr("Connecting…","Соединение…");
  try {
    const reply=await chrome.runtime.sendMessage({type:"DRIVE_SYNC",action,...extra});
    if(!reply?.ok) throw Error(reply?.error || "No response");
    await renderDrive();
    if(action==="download") downloadBackup("cloud",reply.value);
    if(action==="disconnect") $("#driveFiles").replaceChildren();
    if(action==="versions") $("#driveFiles").replaceChildren(...reply.value.map(file=>{
      const button=document.createElement("button");
      button.className="secondary";
      button.textContent=new Date(file.createdTime).toLocaleString(document.documentElement.lang)+" ↓";
      button.onclick=()=>driveAction("download",{id:file.id});
      return button;
    }));
  } catch(e) { $("#driveStatus").dataset.state="error"; $("#driveStatus").textContent=e.message; }
  finally {controls.forEach(b=>b.disabled=false);}
}
$("#copyClient").onclick=async()=>{
  try { await navigator.clipboard.writeText($("#connectedClient code").textContent); $("#copyClient").dataset.tip=tr("Copied","Скопировано"); }
  catch { const range=document.createRange(); range.selectNodeContents($("#connectedClient code")); getSelection().removeAllRanges(); getSelection().addRange(range); }
};
$("#driveConnect").onclick=()=>driveAction("connect",{client:$("#driveClient").value});
$("#driveNow").onclick=()=>driveAction("sync");
$("#driveDisconnect").onclick=()=>driveAction("disconnect");
$("#driveVersions").onclick=()=>driveAction("versions");
document.addEventListener("languagechange",renderDrive);
chrome.storage.onChanged.addListener((c,a)=>{if(a==="local" && (c.driveConfig || c.driveLastSuccess || c.driveError)) renderDrive();});
await renderDrive();

async function helperStatus(cmd="status"){
  const verify=$("#checkLogin");
  verify.textContent=tr("Check sign-in","Проверить вход");
  verify.disabled=true;
  let checking=false;
  const toggle=$("#headlessEnabled"), login=$("#profileLogin"), status=$("#helperStatus");
  $("#helperLabel").textContent=tr("Patchright · separate Chrome profile (macOS)","Patchright · отдельный профиль Chrome (macOS)");
  $("#silentLabel").textContent=tr("Run without a window (Headless)","Проверять без окна (Headless)");
  $("#helperHint").textContent=tr("Sign in, set your delivery region and close the separate window. Turn off Headless to use a minimized window for the next batch. Results and alerts arrive when it reopens. Switching this mode off clears pending results and restores regular tabs.",
    "Войдите в аккаунты, выберите регион доставки и закройте отдельное окно. Если магазин не открывается, выключите Headless. Со следующей проверки Chrome будет запускаться в свёрнутом окне. История и уведомления обновятся при запуске. Выключение режима очищает неполученные результаты и возвращает обычные вкладки.");
  login.textContent=tr("Open sign-in profile","Открыть профиль для входа");
  try{
    const res=await chrome.runtime.sendMessage({type:"HELPER",cmd,enabled:toggle.checked});
    if(!res?.ok)throw Error();
    $("#silentMode").checked=res.headless===true;
    $("#silentMode").disabled=typeof res.headless!=="boolean";
    login.disabled=false;
    login.dataset.action=res.login?"finishLogin":"login";
    if(res.login) login.textContent=tr("Close sign-in profile and resume checks","Закрыть профиль и продолжить проверки");
    status.textContent=res.error?tr("Could not launch Chrome","Не удалось запустить Chrome"):res.login?tr("Checks paused while the separate profile is running","Проверки приостановлены, пока запущен отдельный профиль"):
      tr("Helper connected","Помощник подключён") + " · " + tr("Queued","В очереди")+" "+res.pending+" · "+tr("Read","Получено")+" "+(res.success||0)+(res.failed ? " · "+tr("Failed","Ошибок")+" "+res.failed : "");
    const busyNote=$("#transferBusy");
    busyNote.hidden=!(res.login || res.pending || res.checkingAuth);
    busyNote.textContent=res.login ? tr("Close the separate profile before transferring.","Перед переносом закройте отдельный профиль.") : tr("Wait for checks to finish before transferring.","Перед переносом дождитесь окончания проверок.");
    checking=!!res.checkingAuth;
    verify.disabled=checking || res.login || !!res.pending || res.checkingAuth===undefined;
    if(checking)verify.textContent=tr("Checking sign-in…","Проверяю вход…");
    const caption=document.createElement("small");
    caption.textContent=tr("Last confirmed sign-in status","Последний подтверждённый статус входа");
    const stores=["Ozon","Wildberries","AliExpress"].map((name,i)=>{
      const row=document.createElement("div");
      const value=document.createElement("small");
      const entry=res.auth?.[i];
      const code=entry?.missed ? "unknown" : entry?.status;
      value.textContent=({in:tr("Signed in","Вход выполнен"),out:tr("Sign in required","Нужен вход")}[code]||tr("Could not verify","Не удалось проверить"));
      value.dataset.state=code||"unknown";
      const heading=document.createElement("strong");
      heading.className="profile-store";
      heading.dataset.market=name;
      heading.textContent=name;
      row.append(heading,value);
      function appendDate(timestamp, caption){
        const date=document.createElement("small");
        const label=document.createElement("span");
        label.textContent=caption;
        const time=document.createElement("time");
        time.dateTime=new Date(timestamp).toISOString();
        time.textContent=new Date(timestamp).toLocaleString(document.documentElement.lang,{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
        date.className="profile-check-time";
        date.append(label,time);
        row.append(date);
      }
      const checkedAt=entry?.checkedAt || (!entry?.missed && entry?.at);
      if(checkedAt)appendDate(checkedAt,tr("Checked","Проверено"));
      if(entry?.missed && entry.at)appendDate(entry.at,tr("Last confirmed","Последнее подтверждение"));
      return row;
    });
    $("#profileStatus").replaceChildren(caption,...stores);
  }catch{
    $("#transferBusy").hidden=true;
    $("#profileStatus").replaceChildren();
    status.textContent=tr("Helper unavailable. Run helper/install.command for extension ","Помощник недоступен. Запустите helper/install.command для расширения ")+chrome.runtime.id;
    login.disabled=false;
  }
  toggle.checked=!!(await chrome.storage.local.get("headlessEnabled")).headlessEnabled;
  $("#sessionTransfer").disabled=!toggle.checked;
  $("#singleUseHelper").disabled=!toggle.checked;
  login.disabled=!toggle.checked || checking;
  verify.disabled ||= !toggle.checked;
  $("#sessionTransfer").disabled ||= checking;
  $("#silentMode").disabled ||= !toggle.checked;
  $("#profileStatus").hidden=!toggle.checked;
  $("#helperSettings").classList.toggle("profile-off",!toggle.checked);
}
$("#silentMode").onchange=async event=>{
  const control=event.target;
  control.disabled=true;
  try{
    const response=await chrome.runtime.sendNativeMessage("local.pricesentinel",{cmd:"mode",headless:control.checked});
    if(response?.headless!==control.checked)throw Error();
  }catch{control.checked=!control.checked;alert(tr("Could not change mode","Не удалось изменить режим"));}
  finally{await helperStatus();}
};
$("#headlessEnabled").onchange=async event=>{
  const toggle=event.target;
  toggle.disabled=true;
  $("#singleUseHelper").disabled=$("#silentMode").disabled=$("#profileLogin").disabled=$("#sessionTransfer").disabled=true;
  try{await helperStatus("enable");}finally{toggle.disabled=false;}
};
$("#checkLogin").onclick=()=>helperStatus("auth");
$("#profileLogin").onclick=async()=>{
  const cmd=$("#profileLogin").dataset.action||"login";
  await helperStatus(cmd);
  if(cmd==="finishLogin")setTimeout(()=>helperStatus(),800);
};
document.addEventListener("languagechange",()=>{if ($("#profileLogin").getClientRects().length) void helperStatus();});
setInterval(()=>{if(!document.hidden && $("#profileLogin").getClientRects().length)void helperStatus();},5000);

const transferButton=$("#transferButton");
function transferLabels(){
  $("#sessionTransfer legend").textContent=tr("One-time sign-in transfer","Разовый перенос авторизации");
  $("#transferNote").textContent=tr(
    "Persistent cookies from the selected stores, including preferences, will replace matching cookies in the separate profile. You may still need to sign in.",
    "Постоянные cookies выбранных магазинов, включая настройки, заменят совпадающие cookies в отдельном профиле. Магазин может запросить повторный вход.");
  transferButton.textContent=tr("Copy cookies from this profile","Перенести cookies из этого профиля");
}
transferLabels();
document.addEventListener("languagechange",transferLabels);
transferButton.onclick=async()=>{
  const result=$("#transferResult");
  const selected=[...document.querySelectorAll("#sessionTransfer input:checked")];
  if(!selected.length){result.textContent=tr("Select a store","Выберите магазин");return;}
  if(chrome.extension.inIncognitoContext){result.textContent=tr("Use a regular window","Откройте обычное окно Chrome");return;}
  const permission={permissions:["cookies"]};
  transferButton.disabled=true;
  result.textContent=tr("Checking access…","Проверяю доступ…");
  const root={origins:["https://ozon.ru/*"]};
  const ozon=selected.some(el=>el.value==="www.ozon.ru");
  let release=false,releaseRoot=false;
  try{
    const existing=chrome.permissions.contains(permission);
    const hadRoot=chrome.permissions.contains(root);
    const granted=await chrome.permissions.request(ozon?{...permission,...root}:permission);
    if(!granted){result.textContent=tr("Access denied","Доступ не предоставлен");return;}
    release=!(await existing);
    releaseRoot=ozon && !(await hadRoot);
    const status=await chrome.runtime.sendNativeMessage("local.pricesentinel",{cmd:"status"});
    if(!status.ok)throw Error();
    if(status.login || status.pending){
      result.textContent=tr("Close the separate Chrome profile and wait for checks to finish.","Закройте отдельное окно Chrome и дождитесь окончания проверок.");
      return;
    }
    result.textContent=tr("Copying…","Переношу…");
    const groups=[];
    for(const input of selected){
      const host=input.value;
      if(!["www.ozon.ru","www.wildberries.ru","aliexpress.ru"].includes(host))continue;
      const cookies=(await chrome.cookies.getAll({domain:host.replace(/^www\./,"")})).filter(c=>
        !c.session && !c.partitionKey && [host,host.replace(/^www\./,"")].includes(c.domain.replace(/^\./,"")));
      groups.push({host,cookies});
    }
    const response=await chrome.runtime.sendNativeMessage("local.pricesentinel",{cmd:"transfer",groups});
    if(!response?.ok || !response.counts)throw Error();
    result.textContent=tr("Cookies copied","Перенесено cookies")+" · "+selected.map(input=>
      input.parentElement.textContent.trim()+" — "+(response.counts[input.value]||0)).join(" · ")+
      tr("\nOpen the separate profile to verify sign-in.","\nОткройте отдельный профиль и проверьте вход.");
  }catch{
    result.textContent=tr("Transfer failed. Check the helper and close the separate profile.","Не удалось перенести cookies. Проверьте помощник и закройте отдельный профиль.");
  }finally{
    if(release)await chrome.permissions.remove(permission).catch(()=>false);
    if(releaseRoot)await chrome.permissions.remove(root).catch(()=>false);
    transferButton.disabled=false;
  }
};

async function renderUpdates(probe = false) {
  if (probe) {
    try { hasUpdater = (await chrome.runtime.sendNativeMessage(updaterHost,{cmd:"status"}))?.ok === true; }
    catch { hasUpdater=false; }
  }
  const {releaseInfo,releaseCheckFailed,autoInstallUpdates,installState} =
    await chrome.storage.local.get(["releaseInfo","releaseCheckFailed","autoInstallUpdates","installState"]);
  const version=chrome.runtime.getManifest().version;
  const available=releaseInfo && newer(releaseInfo.version,version);
  $("#releaseVersion").textContent=tr("Installed version","Установленная версия")+" · "+version;
  const status=[];
  if (available) status.push(tr("Available version","Доступна версия")+" "+releaseInfo.version);
  else if (releaseInfo) status.push(tr("You have the latest version","У вас актуальная версия"));
  if (releaseInfo) status.push(tr("Last checked","Последняя проверка")+" · "+new Date(releaseInfo.checked).toLocaleString(document.documentElement.lang));
  if (releaseCheckFailed) status.push(tr("Could not reach GitHub. Try again later.","Не удалось проверить релизы на GitHub. Попробуйте позже."));
  if (available && autoInstallUpdates) {
    if (!releaseInfo.signed) status.push(tr("Automatic installation requires a signed ZIP.","Для автоустановки нужна подпись ZIP."));
    else if (installState==="waiting") status.push(tr("Waiting for price checks to finish","Ожидаем завершения проверки цен"));
    else if (installState==="failed") status.push(tr("Installation failed. Check the updater and try again.","Ошибка установки. Проверьте обновлятор и попробуйте снова."));
  }
  $("#releaseStatus").textContent=status.join(" · ");
  const link=$("#getRelease");
  link.href=available ? downloadUrl(releaseInfo) : releases+"/latest";
  link.textContent=available && releaseInfo.zip ? tr("Download ZIP","Скачать ZIP") : "GitHub Releases";
  $("#manualUpdateHelp").textContent=tr("Stable releases are checked every six hours while Chrome is running. To update manually, extract the ZIP into the same extension folder and click Reload on chrome://extensions.",
    "Расширение проверяет стабильные релизы каждые 6 часов, пока работает Chrome. Для ручного обновления распакуйте ZIP в ту же папку и нажмите «Перезагрузить» на chrome://extensions.");
  const toggle=$("#autoInstallUpdates");
  toggle.checked=!!autoInstallUpdates;toggle.disabled=!hasUpdater && !toggle.checked;
  const os=(await chrome.runtime.getPlatformInfo()).os;
  const script=os==="win" ? "updater/install-windows.cmd" : "updater/install-macos.command";
  $("#updaterHelp").textContent=hasUpdater ? tr("Optional updater connected.","Обновлятор подключён.") :
    ["win","mac"].includes(os) ? tr("Optional. In the installed extension folder run ","По желанию: из папки установленного расширения запустите ")+script+tr(", enter this extension ID and reopen this section.",", введите этот ID расширения и снова откройте раздел.") :
    tr("The optional updater supports Windows and macOS.","Автоустановка доступна на Windows и macOS.");
  $("#updaterId").textContent=hasUpdater ? "" : chrome.runtime.id;
}
$("#autoInstallUpdates").onchange=async event=>{
  await chrome.storage.local.set({autoInstallUpdates:event.target.checked});
  await chrome.storage.local.remove("installState");
  if (event.target.checked) $("#checkRelease").click();
};
$("#checkRelease").onclick=async event=>{
  const button=event.currentTarget;button.disabled=true;
  try { await chrome.runtime.sendMessage({type:"CHECK_RELEASE"}); }
  finally { button.disabled=false; await renderUpdates(true); }
};
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==="local" && !$("#updates").hidden && ["releaseInfo","releaseCheckFailed","autoInstallUpdates","installState"].some(k=>k in changes)) void renderUpdates();
});
document.addEventListener("languagechange",()=>{if(!$("#updates").hidden)void renderUpdates();});
