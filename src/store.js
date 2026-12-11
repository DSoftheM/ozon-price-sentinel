export const DEFAULTS = { horizontalLegend: false, pauseDays: 30, axisMode: "minimum", axisMinimum: 30, backgroundTabLimit: 2, trashMonths: 6, averageMode: "unique", averageStart: 3, averageFull: 20, nameLimit: 50, nearMinPercent: 5, checkHours: 3, sound: true, alertTarget: false, alertNearMin: true, alertDelayDays: 30, historyDays: 730, backgroundChecks: true, singleUseHelper: false, theme: "system" };

export function normalizeSettings({alertDelayMonths, ...values} = {}) {
  if (values.alertDelayDays == null && alertDelayMonths != null)
    values.alertDelayDays = Math.round(Number(alertDelayMonths) * 30);
  return { ...DEFAULTS, ...values };
}
export function historyCutoff(settings, now) {
  return settings.historyDays === 0 ? -Infinity : now - settings.historyDays * 86400000;
}
export async function getState() {
  const { products = {}, settings = DEFAULTS } = await chrome.storage.local.get(["products", "settings"]);
  return { products, settings: normalizeSettings(settings) };
}
export async function saveState(state) { await chrome.storage.local.set(state); }
export function alertsReadyAt(product, settings, now = Date.now()) {
  return new Date(product.createdAt ?? now).getTime() + settings.alertDelayDays * 86400000;
}
export const idFor = url => new URL(url).pathname.match(/product\/[^/]+-(\d+)/)?.[1] || btoa(url).replaceAll("=", "");
export const rubles = n => new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n);
let systemColors;
let activeTheme;
function updateTheme() {
  const resolved = activeTheme === "system" ? (systemColors.matches ? "dark" : "light") : activeTheme;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}
export function applyTheme(theme) {
  if (!systemColors) {
    // The embedded settings page follows the dashboard window's OS preference.
    const host = window.frameElement && location.pathname === "/options.html" ? window.parent : window;
    systemColors = host.matchMedia("(prefers-color-scheme: dark)");
    systemColors.addEventListener("change", updateTheme);
  }
  activeTheme = theme;
  updateTheme();
}

export function nameLimit(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(200, Math.max(1, Math.floor(n))) : DEFAULTS.nameLimit;
}
export function shortName(value, limit) {
  const chars = Array.from(value || "");
  const max = nameLimit(limit);
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : chars.join("");
}

export function averagePrice(product, mode) {
  const observations = (product.history || []).filter(check => !check.carriedPrice).map(check => Number(check.price))
    .filter(price => Number.isFinite(price) && price > 0);
  const prices = mode === "checks" ? observations : [...new Set(observations)];
  const count = prices.length;
  return { mean: count ? prices.reduce((sum, price) => sum + price, 0) / count : null, count };
}

export function productAlertsEnabled(product, now = Date.now()) {
  return product.notificationsEnabled !== false && !(product.alertsPausedUntil > now);
}
