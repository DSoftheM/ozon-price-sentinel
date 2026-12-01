import { viewReady } from "./view-storage.js";
import { stateKeys, isViewKey } from "./sync-model.js";
await viewReady;
import "./instant-tip.js";
import { initLanguage, tr } from "./language.js";
import { getState, applyTheme, nameLimit, DEFAULTS } from "./store.js";

if (window.parent !== window) document.documentElement.classList.add("embedded");
await initLanguage();

const state = await getState();
const $ = (selector) => document.querySelector(selector);
const settings = state.settings;

$("#trashMonths").value = settings.trashMonths;
async function renderTrash() {
  const { trash = {} } = await chrome.storage.local.get("trash");
  const rows = [];
  for (const [id, entry] of Object.entries(trash)) {
    if (!(entry.expiresAt > Date.now())) continue;
    const row = document.createElement("p");
    row.textContent = entry.product.title + " · " + tr("Restore until ", "Восстановить до ") +
      new Date(entry.expiresAt).toLocaleDateString(document.documentElement.lang) + " ";
    const button = document.createElement("button");
    button.textContent = tr("Restore", "Восстановить");
    button.onclick = async () => {
      const result = await chrome.runtime.sendMessage({ type: "RESTORE_PRODUCT", id });
      if (!result?.ok) alert(tr("Could not restore the product.", "Не удалось восстановить товар."));
      await renderTrash();
    };
    row.append(button);
    rows.push(row);
  }
  $("#trashList").replaceChildren(...(rows.length ? rows : [tr("No deleted products.", "Корзина пуста.")]));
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
$("#alertDelayMonths").value = settings.alertDelayMonths;
$("#backgroundTabLimit").value = settings.backgroundTabLimit;
$("#backgroundTabCount").value = $("#backgroundTabLimit").value;
$("#backgroundTabLimit").oninput = event => { $("#backgroundTabCount").value = event.target.value; };
$("#checkHours").value = settings.checkHours;
$("#historyDays").value = settings.historyDays;
$("#sound").checked = settings.sound;
$("#alertTarget").checked = settings.alertTarget;
$("#alertNearMin").checked = settings.alertNearMin;
$("#backgroundChecks").checked = settings.backgroundChecks;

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
    if (control.type === "checkbox") patch[key] = control.checked;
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
  downloadBackup("backup", { products, settings, trash });
};
$("#settingsExport").onclick = async () => {
  const { settings, language } = await chrome.storage.local.get(["settings", "language"]);
  downloadBackup("settings", { settings: { ...DEFAULTS, ...settings }, language: language ?? "ru" });
};
$("#resetData").onclick = async () => {
  if (!confirm(tr("Delete all tracked products, price history and targets? You can restore them only from a backup.", "Удалить все товары, историю и целевые цены? Для восстановления потребуется резервная копия."))) return;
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
      ...Object.fromEntries(Object.entries(backup).filter(([key]) => stateKeys.includes(key) || isViewKey(key))),
      products: backup.products,
      trash: backup.trash || {},
      settings: { ...settings, ...backup.settings },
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
const tabs = Array.from(document.querySelectorAll(".settings-tabs [role=tab]"));
function selectTab(active) {
  for (const tab of tabs) {
    const selected = tab === active;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
  }
  $("#compressionChoices").hidden = true;
  previewCompression();
}
for (const [index, tab] of tabs.entries()) {
  tab.onclick = () => selectTab(tab);
  tab.onkeydown = event => {
    const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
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
      downloadBackup("backup", { products, settings: { ...DEFAULTS, ...settings }, trash });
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
  $("#driveClient").disabled=!!driveConfig;
  $("#driveNow").hidden=$("#driveVersions").hidden=$("#driveDisconnect").hidden=!driveConfig;
  $("#driveConnect").textContent=driveConfig ? tr("Sign in again","Войти снова") : tr("Connect Google Drive","Подключить Google Диск");
  $("#driveNow").textContent=tr("Sync now","Синхронизировать сейчас");
  $("#driveDisconnect").textContent=tr("Disconnect","Отключить");
  $("#driveVersions").textContent=tr("Download earlier backups","Скачать предыдущие копии");
  $("#driveStatus").textContent=[driveConfig?.email,driveLastSuccess && tr("Last sync · ","Последняя синхронизация · ")+new Date(driveLastSuccess).toLocaleString(document.documentElement.lang),driveError].filter(Boolean).join(" · ");
}
async function driveAction(action,extra={}) {
  const controls=[...$("#drive").querySelectorAll("button")];
  controls.forEach(b=>b.disabled=true);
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
  } catch(e) { $("#driveStatus").textContent=e.message; }
  finally {controls.forEach(b=>b.disabled=false);}
}
$("#driveConnect").onclick=()=>driveAction("connect",{client:$("#driveClient").value});
$("#driveNow").onclick=()=>driveAction("sync");
$("#driveDisconnect").onclick=()=>driveAction("disconnect");
$("#driveVersions").onclick=()=>driveAction("versions");
document.addEventListener("languagechange",renderDrive);
chrome.storage.onChanged.addListener((c,a)=>{if(a==="local" && (c.driveLastSuccess || c.driveError)) renderDrive();});
await renderDrive();
