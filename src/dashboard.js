import {watchSettingsWarnings} from "./settings-warning.js";
import { alertKeys, alertTime, isAlertKey, migrateLastAlert } from "./alert-history.js";
import { productFamilies } from "./product-families.js";
import { isViewKey } from "./sync-model.js";
import { viewStorage, viewReady } from "./view-storage.js";
await viewReady;
import "./instant-tip.js";
import { initPanelSizes } from "./panel-sizes.js";
import { initLanguage, language, tr } from "./language.js";
import { productAlertsEnabled, averagePrice, getState, rubles, applyTheme, alertsReadyAt, shortName } from "./store.js";

await initLanguage();
watchSettingsWarnings(document.querySelector("#settings"));
initPanelSizes(document.querySelector(".dashboard-grid"));
const overviewPanel = document.querySelector("#overview");
function syncOverviewOffset() {
  const top = overviewPanel.getBoundingClientRect().top + window.scrollY;
  overviewPanel.style.setProperty("--overview-top", top + "px");
}
const headerSizes = new ResizeObserver(syncOverviewOffset);
headerSizes.observe(document.querySelector("header"));
headerSizes.observe(document.querySelector(".heading"));
window.addEventListener("resize", syncOverviewOffset);
syncOverviewOffset();

const $ = (selector) => document.querySelector(selector);
const esc = (value) =>
  String(value || "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const fmt = (timestamp) =>
  new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(timestamp);
const date = (timestamp) =>
  new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-GB", { day: "2-digit", month: "short" }).format(
    timestamp,
  );
const COLORS = [
  "#005bff",
  "#e25d33",
  "#8b5cf6",
  "#008b68",
  "#d18c00",
  "#d63b7b",
];
let selectedIds = null;
let displaySettings = {};
function nameLabel(name, full = name) {
  return `<span data-tip="${esc(full)}">${esc(shortName(name, displaySettings.nameLimit))}</span>`;
}
function fullName(product) {
  return [...new Set([product.title, product.variantLabel].filter(Boolean))].join(" — ");
}
let visibleProducts = [];
let catalog = [];
let pinnedIds = [];
function searchTerms(value) {
  const en = "`qwertyuiop[]asdfghjkl;'zxcvbnm,./";
  const ru = "ёйцукенгшщзхъфывапролджэячсмитьбю.";
  const query = value.trim().toLowerCase();
  const swap = (from, to) => Array.from(query, c => from.includes(c) ? to[from.indexOf(c)] : c).join("");
  return [query, swap(en, ru), swap(ru, en)].map(term => term.replaceAll("ё", "е"));
}
function showPinned() {
  const badges = pinnedIds.map(id => catalog.find(p => p.id === id)).filter(Boolean);
  $("#pinned").innerHTML = badges.length ? `<span class="pinned-label">${tr("Pinned", "Закреплённые")}</span>` + badges.map(p =>
    `<button type="button" data-pinned-id="${esc(p.id)}" aria-pressed="${selectedIds.has(p.id)}">${nameLabel(productName(p), fullName(p))}</button>`).join(" ") : catalog.length
    ? `<span class="pinned-label">${tr("Pinned · Click the pin in Best bargains now to pin a product", "Закреплённые · Нажмите на значок кнопки в «Выгодных предложениях», чтобы закрепить товар")}</span>` : "";
}
function pinButton(p, inTooltip = false) {
  const active = pinnedIds.includes(p.id);
  const label = active ? tr("Unpin", "Открепить") : tr("Pin", "Закрепить");
  const attrs = inTooltip ? `class="observation-icon pin-product" aria-label="${label}"`
    : `class="refresh-one pin-product" data-tip="${label}" aria-label="${label} — ${esc(fullName(p))}"`;
  return `<button type="button" ${attrs} data-pin-id="${esc(p.id)}" aria-pressed="${active}">
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <g transform="rotate(40 12 12)"><path fill="${active ? "currentColor" : "none"}" d="M7 3h10v2l-2 1v5l3 3v1H6v-1l3-3V6L7 5Z"/><path d="M12 15v7"/></g>
    </svg></button>`;
}
document.addEventListener("click", async event => {
  const button = event.target.closest("[data-pin-id]");
  if (!button) return;
  const id = button.dataset.pinId;
  await navigator.locks.request("sentinel-state", async () => {
    const { pinnedProductIds: ids = [] } = await chrome.storage.local.get("pinnedProductIds");
    await chrome.storage.local.set({ pinnedProductIds: ids.includes(id)
      ? ids.filter(item => item !== id) : [id, ...ids] });
  });
});
async function openProduct(id) {
  if (!catalog.some(p => p.id === id)) return;
  if (!visibleProducts.some(p => p.id === id)) clearSearch();
  selectedIds = new Set([id]);
  await saveDashboardPreferences();
  await render();
  $("#overview").scrollIntoView({block: "start"});
}
let selectedTimeRange = null;
let comparisonChart = null;
let comparisonData = null;
let groupSeries = true;
let manualGroups = [];
let legendFamilies = [];
let preferencesLoaded = false;

async function changeDashboardPrefs(update) {
  await navigator.locks.request("sentinel-state", async () => {
    const { dashboardPrefs = {} } = await chrome.storage.local.get("dashboardPrefs");
    await chrome.storage.local.set({ dashboardPrefs: { ...dashboardPrefs, ...update(dashboardPrefs) } });
  });
}
async function saveDashboardPreferences() {
  await changeDashboardPrefs(() => ({ selectedIds: [...selectedIds], groupSeries, manualGroups }));
}
// Keep navigation local to the dashboard tab. Price checks and redraws often
// repeat the same view and must not create another step.
const chartHistory = [];
let lastChartView;
function recordChartView() {
  const view = JSON.stringify({ids: [...selectedIds].sort(), presetRange, selectedTimeRange, groupSeries});
  if (view === lastChartView) return;
  if (lastChartView) chartHistory.push(lastChartView);
  lastChartView = view;
}

function previousChartView() {
  if (!chartHistory.length) return;
  lastChartView = chartHistory.pop();
  const view = JSON.parse(lastChartView);
  selectedIds = new Set(view.ids);
  groupSeries = view.groupSeries;
  presetRange = view.presetRange;
  selectedTimeRange = view.selectedTimeRange;
  viewStorage.setItem(rangeKey, presetRange);
  if (selectedTimeRange) viewStorage.setItem(zoomKey, JSON.stringify(selectedTimeRange));
  else viewStorage.removeItem(zoomKey);
  void saveDashboardPreferences();
  refreshOverview();
  $("#overview [data-chart-back]").focus({preventScroll: true});
}

function refreshOverview() {
  recordChartView();
  syncRangeLabel();
  for (const badge of $("#pinned").querySelectorAll("[data-pinned-id]")) {
    badge.setAttribute("aria-pressed", String(selectedIds.has(badge.dataset.pinnedId)));
  }
  for (const checkbox of document.querySelectorAll(".ranking-series")) {
    checkbox.checked = selectedIds.has(checkbox.value);
  }
  const previousPanel = overviewPanel.querySelector(".overview");
  const legendOffset = previousPanel?.querySelector(".legend-scroll")?.scrollLeft || 0;
  const scrollTop = previousPanel?.scrollTop || 0;
  const scrollLeft = previousPanel?.scrollLeft || 0;
  overviewPanel.innerHTML = overview(visibleProducts, presetRange);
  for (const input of $("#overview").querySelectorAll(".family-toggle input[data-mixed]")) input.indeterminate = true;
  const legend = overviewPanel.querySelector(".legend-scroll");
  if (legend) legend.scrollLeft = legendOffset;
  renderComparisonChart();
  overviewPanel.querySelector(".overview").scrollTo(scrollLeft, scrollTop);
}

// Column balancing can move the destination even when scrollTop is restored.
function refreshGroupedLegend(target) {
  const row = target.closest(".series-toggle");
  const family = target.closest("[data-family-index]");
  const anchor = row || family.querySelector(".family-heading");
  const id = row ? row.querySelector("input").value : family.querySelector(".series-toggle input").value;
  const top = anchor.getBoundingClientRect().top;
  const scrolled = overviewPanel.querySelector(".overview").scrollTop > 0;
  refreshOverview();
  if (!scrolled || !id) return;
  const input = overviewPanel.querySelector(`.series-toggle input[value="${CSS.escape(id)}"]`);
  const heading = input?.closest(".series-family")?.querySelector(".family-heading");
  const replacement = row && row !== family ? input?.closest(".series-toggle") : heading || input?.closest(".series-toggle");
  if (replacement) overviewPanel.querySelector(".overview").scrollTop += replacement.getBoundingClientRect().top - top;
}

function groupedLegend(series, compare) {
  // Resolve whole groups before applying search so a drop keeps hidden members.
  const visible = new Map(series.map(item => [item.product.id, item]));
  const assigned = new Set(manualGroups.flatMap(group => group.ids));
  const automatic = productFamilies(catalog.filter(p => !assigned.has(p.id)).map(product => ({product})), compare);
  const groups = automatic.map(({key, name, members}) => ({
    key, name, ids: members.map(item => item.product.id)
  }));
  for (const group of manualGroups) groups.push({...group, manual: true});
  const result = [];
  for (const group of groups) {
    const members = group.ids.map(id => visible.get(id)).filter(Boolean);
    if (!members.length) continue;
    members.sort((a, b) => compare(productName(a.product), productName(b.product)));
    result.push({...group, members});
  }
  const label = group => group.manual || group.members.length > 1 ? group.name : productName(group.members[0].product);
  return result.sort((a, b) => compare(label(a), label(b)));
}

let draggedId;
let highlighted;
function highlightDrop(target) {
  if (target === highlighted) return;
  highlighted?.classList.remove("drop-target");
  highlighted = target;
  highlighted?.classList.add("drop-target");
}
overviewPanel.addEventListener("dragstart", event => {
  const row = event.target.closest(".series-toggle");
  if (!groupSeries || !row) return;
  draggedId = row.querySelector("input").value;
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("application/x-sentinel-product", draggedId);
});
overviewPanel.addEventListener("dragover", event => {
  if (!draggedId) return;
  const target = event.target.closest(".series-family, .series-toggle");
  const family = target?.closest("[data-family-index]");
  if (!family || legendFamilies[family.dataset.familyIndex].ids.includes(draggedId)) {
    highlightDrop(null);
    return;
  }
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  highlightDrop(family);
});
overviewPanel.addEventListener("dragleave", event => {
  if (!highlighted?.contains(event.relatedTarget)) highlightDrop(null);
});
document.addEventListener("dragend", () => {
  draggedId = null;
  highlightDrop(null);
});
overviewPanel.addEventListener("drop", async event => {
  const target = event.target.closest("[data-family-index]");
  if (!draggedId || !target || target !== highlighted) return;
  event.preventDefault();
  const group = legendFamilies[target.dataset.familyIndex];
  const id = draggedId;
  draggedId = null;
  highlightDrop(null);
  manualGroups = manualGroups.filter(entry => entry.key !== group.key || !group.manual)
    .map(entry => ({...entry, ids: entry.ids.filter(member => member !== id)}))
    .filter(entry => entry.ids.length > 1);
  const key = group.manual ? group.key : "manual-" + crypto.randomUUID();
  const name = group.ids.length === 1 ? group.members[0].product.title : group.name;
  manualGroups.push({key, name, ids: [...group.ids, id]});
  refreshGroupedLegend(event.target);
  await saveDashboardPreferences();
});
overviewPanel.addEventListener("click", async event => {
  const reset = event.target.closest("[data-reset-family]");
  if (!reset) return;
  manualGroups = manualGroups.filter(group => group.key !== reset.dataset.resetFamily);
  refreshGroupedLegend(reset);
  await saveDashboardPreferences();
});

function overview(products, range) {
  const cutoff = selectedTimeRange?.min ?? (range === "all" ? 0 : Date.now() - Number(range) * 86400000);
  const allSeries = products.map((product, i) => ({
    product,
    color: COLORS[i % COLORS.length],
    history: (product.history || []).filter((x) => x.at >= cutoff && x.at <= (selectedTimeRange?.max ?? Infinity)),
  }));
  const series = allSeries.filter(
    (item) => selectedIds.has(item.product.id) && item.history.length,
  );
  const groupingTip = tr(
    "Drag a product onto another product or group to group them manually. Use ↶ to restore automatic grouping. Products with a shared group ID go together. For other products, the extension ignores recognized colors, sizes and quantities, then compares words. A shared opening or brand name makes a match more likely. Model numbers usually have to match. A product must match every member of its group.",
    "Перетащите товар на другой товар или группу. Кнопка ↶ возвращает автоматическую группировку. Товары с общим идентификатором группы объединяются сразу. У остальных расширение убирает из названий распознанные цвета, размеры и количество, затем сравнивает слова. Совпадения в начале названия или в бренде усиливают сходство. Номера моделей обычно должны совпадать. Каждый товар должен подходить ко всем остальным в группе."
  );
  const backLabel = tr("Previous chart view", "Предыдущий вид графика");
  const back = `<button type="button" class="chart-back" data-chart-back aria-label="${backLabel}" data-tip="${backLabel}" ${chartHistory.length ? "" : "disabled"}>←</button>`;
  const actions = `<div class="series-actions">${back}<button data-series-action="all">${tr("Select all", "Выбрать все")}</button><button data-series-action="clear">${tr("Clear", "Снять выбор")}</button><button type="button" data-open-sets aria-haspopup="dialog" aria-controls="chartSets">${tr("Saved sets", "Наборы")}</button><button type="button" data-toggle-grouping data-tip="${esc(groupingTip)}" aria-pressed="${groupSeries}">${tr("Group products", "Группировка")}</button></div>`;
  const byName = new Intl.Collator(language, { sensitivity: "base", numeric: true });
  legendFamilies = groupSeries ? groupedLegend(allSeries, byName.compare)
    : [...allSeries].sort((a, b) => byName.compare(productName(a.product), productName(b.product)))
      .map(item => ({members: [item]}));
  const legend = `<div class="legend${displaySettings.horizontalLegend ? " legend-scroll" : ""}">` + legendFamilies.map(({key, name, members, manual}, index) => {
    const multiple = manual || members.length > 1;
    const labels = members.map(({product, color}) => {
      const label = productName(product);
      const duplicate = multiple && members.some(other => other.product !== product && productName(other.product) === label);
      return `<label class="series-toggle" draggable="${groupSeries}" ${multiple ? "" : `data-family-index="${index}"`}><input type="checkbox" value="${esc(product.id)}" ${selectedIds.has(product.id) ? "checked" : ""}><i style="background:${color}"></i><span>${nameLabel(label, fullName(product))}${duplicate ? " · " + esc(product.id) : ""}</span></label>`;
    }).join("");
    if (!multiple) return labels;
    const checked = members.filter(({product}) => selectedIds.has(product.id)).length;
    const storageKey = "sentinel.foldedFamily." + encodeURIComponent(key);
    const folded = localStorage.getItem(storageKey) === "true";
    const tip = tr("Expand or collapse group", "Развернуть или свернуть группу");
    const resetTip = tr("Restore automatic grouping for these products", "Вернуть товары группы к автоматической группировке");
    const reset = manual ? `<button type="button" data-reset-family="${esc(key)}" aria-label="${resetTip}" data-tip="${resetTip}">↶</button>` : "";
    return `<div class="series-family" data-family-index="${index}"><div class="family-heading"><button type="button" class="family-fold" data-fold-key="${esc(storageKey)}" aria-expanded="${!folded}" aria-controls="family-members-${index}" aria-label="${tip} — ${esc(name)}" data-tip="${tip}"></button><label class="family-toggle"><input type="checkbox" ${checked === members.length ? "checked" : ""} ${checked && checked < members.length ? "data-mixed" : ""}>${nameLabel(name)} <small>${checked}/${members.length}</small></label>${reset}</div><div id="family-members-${index}" ${folded ? "hidden" : ""}>${labels}</div></div>`;
  }).join("") + "</div>";
  // Products can cost hundreds or tens of thousands of rubles. A common absolute
  // scale squashes inexpensive products into a flat line, so compare each series
  // relative to its own recorded low. Hover cards retain the exact ruble price.
  const withRelativePrices = series.map((item) => {
    const lowPrice = Math.min(
      ...item.product.history.map((entry) => entry.price),
      item.product.price,
    );
    return {
      ...item,
      history: item.history.map((entry) => ({
        ...entry,
        relative: ((entry.price - lowPrice) / lowPrice) * 100,
      })),
    };
  });
  comparisonData = withRelativePrices;
  return `<section class="overview"><div class="section-title"><div><h2>${tr("All products — one price chart", "История цен")}</h2></div>${actions}</div>${legend}<div class="chart-axis-caption">${tr("Above recorded low", "Выше минимума")}</div><div class="comparison-chart chartjs-wrap"><canvas id="comparisonChart" aria-label="${tr("Combined relative price chart", "Сравнение цен")}"></canvas></div></section>`;
}
function renderComparisonChart() {
  hideChartTooltip();
  comparisonChart?.destroy();
  comparisonChart = null;
  const canvas = $("#comparisonChart");
  if (!canvas || !comparisonData || !window.Chart) return;
  let drag = null;
  const chart = comparisonChart = new window.Chart(canvas, {
    plugins: [{
      id: "timeSelection",
      afterDraw(chart) {
        if (!drag || Math.abs(drag.end - drag.start) < 6) return;
        const { top, bottom } = chart.chartArea;
        chart.ctx.save();
        chart.ctx.fillStyle = "rgba(64, 139, 255, 0.28)";
        chart.ctx.fillRect(drag.start, top, drag.end - drag.start, bottom - top);
        chart.ctx.restore();
      },
    }],
    type: "line",
    data: {
      datasets: comparisonData.map(({ product, color, history }) => ({
        label: shortName(productName(product), displaySettings.nameLimit),
        fullName: fullName(product),
        readyAt: alertsReadyAt(product, displaySettings),
        productId: product.id,
        productUrl: product.url,
        data: history.map((point) => ({
          x: point.at,
          y: point.relative,
          price: point.price,
          inStock: point.inStock,
          carriedPrice: point.carriedPrice,
        })),
        borderColor: color,
        backgroundColor: color,
        borderWidth: 2,
        pointRadius: ctx => ctx.raw?.inStock === false ? 4 : 1.5,
        pointStyle: ctx => ctx.raw?.inStock === false ? "rectRot" : "circle",
        pointBackgroundColor: ctx => ctx.raw?.inStock === false ? "#c0cad8" : color,
        pointBorderColor: ctx => ctx.raw?.inStock === false ? "#91a0b4" : color,
        pointHoverRadius: 4,
        pointHitRadius: 10,
        tension: 0.12,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      normalized: true,
      interaction: { mode: "nearest", intersect: false },
      onClick: (_event, elements, chart) => {
        if (!elements.length) return;
        const id = chart.data.datasets[elements[0].datasetIndex].productId;
        if (selectedIds.size === 1 && selectedIds.has(id)) return;
        selectedIds = new Set([id]);
        void saveDashboardPreferences();
        requestAnimationFrame(refreshOverview);
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: false,
          external: showChartTooltip,
          displayColors: false,
          padding: 12,
          bodySpacing: 5,
          filter: (_item, index) => index === 0,
          callbacks: {
            title: ([item]) => item.dataset.fullName || item.dataset.label,
            label: item => {
              return [
                fmt(item.raw.x),
                ...(item.raw.inStock === false ? [tr("Out of stock at this check", "На момент проверки товара не было в наличии")] : []),
                (item.raw.carriedPrice ? tr("Last known price", "Последняя известная цена") : tr("Price", "Цена")) + ": " + rubles(item.raw.price),
                tr("Above low", "Выше минимума") + ": " + item.raw.y.toLocaleString(language, { maximumFractionDigits: 1 }) + "%",
              ];
            },
          },
        },
      },
      scales: {
        x: {
          type: "linear",
          ...selectedTimeRange,
          display: comparisonData.length > 0,
          bounds: "data",
          grid: { color: "#34445a" },
          ticks: {
            color: "#aab7ca",
            count: context => Math.max(2, Math.min(32, Math.floor(context.chart.width / 82))),
            maxRotation: 0,
            autoSkipPadding: 10,
            callback(value) {
              const at = Number(value);
              return this.max - this.min < 2 * dayInMs
                ? new Date(at).toLocaleTimeString(language, {hour: "2-digit", minute: "2-digit"})
                : date(at);
            },
          },
        },
        y: {
          beginAtZero: true,
          suggestedMax: displaySettings.axisMode === "minimum" ? displaySettings.axisMinimum : undefined,
          grid: { color: "#34445a" },
          ticks: { color: "#aab7ca", callback: (value) => `+${value}%` },
        },
      },
    },
  });
  function pixelX(event) {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * chart.width / rect.width;
    return Math.max(chart.chartArea.left, Math.min(chart.chartArea.right, x));
  }
  canvas.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    const rect = canvas.getBoundingClientRect();
    const y = (event.clientY - rect.top) * chart.height / rect.height;
    const { left, right, top, bottom } = chart.chartArea;
    const x = pixelX(event);
    if (x <= left || x >= right || y < top || y > bottom) return;
    drag = { start: x, end: x, pointer: event.pointerId };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", event => {
    if (drag?.pointer !== event.pointerId) return;
    drag.end = pixelX(event);
    chart.draw();
  });
  canvas.addEventListener("pointerup", event => {
    if (drag?.pointer !== event.pointerId) return;
    const { start } = drag;
    const end = pixelX(event);
    drag = null;
    if (Math.abs(end - start) < 6) { chart.draw(); return; }
    const x = chart.scales.x;
    selectedTimeRange = {
      min: x.getValueForPixel(Math.min(start, end)),
      max: x.getValueForPixel(Math.max(start, end)),
    };
    viewStorage.setItem(zoomKey, JSON.stringify(selectedTimeRange));
    refreshOverview();
  });
  canvas.addEventListener("lostpointercapture", () => {
    if (drag) { drag = null; chart.draw(); }
  });
}
function deal(product) {
  const low = Math.min(
    ...(product.history || []).map((x) => x.price),
    product.price,
  );
  const gap = product.price - low;
  // 100% means current price equals its record low, so sorting descending surfaces
  // the products that are currently closest to their own historical minimum.
  const score = product.price ? (low / product.price) * 100 : 0;
  return { low, gap, score, relativeGap: low ? gap / low : 0 };
}
function shopName(url) {
  if (url?.protocol !== "https:") return null;
  if (["www.wildberries.ru", "wildberries.ru"].includes(url.hostname)) return "Wildberries";
  if (url.hostname === "aliexpress.ru") return "AliExpress";
  if (url.hostname === "ozon.ru" || url.hostname.endsWith(".ozon.ru")) return "Ozon";
  return null;
}
function productName(product) {
  // Variant cards already sit under the shared product heading. Keeping the
  // option itself as the name makes legends and rankings readable.
  return (product.id?.startsWith("wb-") || product.url?.startsWith("https://aliexpress.ru/")) ? fullName(product) : product.variantLabel || product.title;
}
function refreshPriceButton(product, compact = false) {
  const label = tr("Refresh price", "Обновить цену");
  return `<button type="button" class="refresh-one" data-refresh-one="${esc(product.id)}" data-tip="${label}" aria-label="${label} — ${esc(fullName(product))}">${compact ? "↻" : label}</button>`;
}
document.addEventListener("click", async event => {
  const button = event.target.closest("[data-refresh-one]");
  if (!button || button.disabled) return;
  const compact = button.closest(".ranking-product");
  button.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "REFRESH_ONE", id: button.dataset.refreshOne });
    if (!result?.ok) throw new Error(result?.error || tr("No response", "Нет ответа"));
    button.dataset.tip = tr("Queued", "В очереди");
    button.textContent = compact ? "✓" : button.dataset.tip;
  } catch (error) {
    alert(tr("Could not request price check: ", "Не удалось запустить проверку: ") + error.message);
  } finally {
    setTimeout(() => {
      button.disabled = false;
      button.dataset.tip = tr("Refresh price", "Обновить цену");
      button.textContent = compact ? "↻" : button.dataset.tip;
    }, 1800);
  }
});
const dayInMs = 86400000;
function daysRemaining(end, now) {
  return Math.max(0, Math.ceil((end - now) / dayInMs));
}
const averageTip = document.querySelector("#averageTip");
function showAverageTip(event) {
  const cell = event.target.closest("[data-average-tip]");
  if (!cell) return;
  const { averageTip: message, difference } = cell.dataset;
  if (difference) {
    const [before, after] = message.split(difference);
    const percent = document.createElement("strong");
    percent.textContent = difference;
    percent.style.color = getComputedStyle(cell).color;
    averageTip.replaceChildren(before, percent, after);
  } else {
    averageTip.textContent = message;
  }
  averageTip.hidden = false;
  const rect = cell.getBoundingClientRect();
  const left = Math.max(4, Math.min(rect.left, innerWidth - averageTip.offsetWidth - 4));
  const below = rect.bottom + 5;
  averageTip.style.left = left + "px";
  averageTip.style.top = (below + averageTip.offsetHeight <= innerHeight ? below : Math.max(0, rect.top - averageTip.offsetHeight - 5)) + "px";
}
function hideAverageTip() { averageTip.hidden = true; }
const rankingPanel = document.querySelector("#ranking");
rankingPanel.addEventListener("pointerover", showAverageTip);
rankingPanel.addEventListener("focusin", showAverageTip);
rankingPanel.addEventListener("pointerout", hideAverageTip);
rankingPanel.addEventListener("focusout", hideAverageTip);
document.addEventListener("scroll", hideAverageTip, true);
document.addEventListener("keydown", event => { if (event.key === "Escape") hideAverageTip(); });

function averagePriceCell(product) {
  const { mean, count } = averagePrice(product, displaySettings.averageMode);
  if (mean === null) return `<td tabindex="0" data-average-tip="${tr("No recorded prices yet.", "Пока нет замеров цены.")}">—</td>`;
  const saving = product.price > 0 ? (1 - product.price / mean) * 100 : 0;
  const green = Math.min(100, Math.max(0, (saving - displaySettings.averageStart) * 100 / (displaySettings.averageFull - displaySettings.averageStart)));
  const difference = Math.abs(saving).toLocaleString(language, { maximumFractionDigits: 1 }) + "%";
  let comparison = tr("Current price unavailable.", "Текущая цена пока неизвестна.");
  if (product.price > 0) {
    if (saving > 0) comparison = tr(`Current price is ${difference} below average.`, `Текущая цена ниже средней на ${difference}.`);
    else if (saving < 0) comparison = tr(`Current price is ${difference} above average.`, `Текущая цена выше средней на ${difference}.`);
    else comparison = tr("Current price equals the average.", "Текущая цена равна средней.");
  }
  const sample = displaySettings.averageMode !== "checks" ? "" : tr(` Price checks: ${count}.`, ` Замеров: ${count}.`);
  const percentAttribute = product.price > 0 && saving !== 0 ? ` data-difference="${esc(difference)}"` : "";
  return `<td tabindex="0" data-average-tip="${esc(comparison + sample)}"${percentAttribute} style="color:color-mix(in srgb, var(--muted), var(--average-green) ${green}%)">${rubles(Math.round(mean))}</td>`;
}

const alertModes = ["on", "off", "pause"];
const filterKey = "sentinel.alertFilter";
const savedModes = (viewStorage.getItem(filterKey) || "").split(",");
const alertFilter = new Set(alertModes.filter(mode => savedModes.includes(mode)));
function notificationMode(product, now = Date.now()) {
  if (productAlertsEnabled(product, now)) return "on";
  return product.notificationsEnabled === false ? "off" : "pause";
}
function notificationFilter() {
  const options = [["all", tr("All", "Все")], ["on", tr("Enabled", "Включены")],
    ["off", tr("Disabled", "Выключены")], ["pause", tr("Paused", "На паузе")]];
  const label = tr("Show by notification status", "Показывать по статусу уведомлений");
  return `<div class="notification-filter" role="group" aria-label="${label}"><span>${tr("Filter by alert status", "Фильтр по статусу уведомлений")}</span>${options.map(([mode, text]) =>
    `<button type="button" data-alert-filter="${mode}" aria-pressed="${mode === "all" ? !alertFilter.size : alertFilter.has(mode)}">${text}</button>`
  ).join("")}</div>`;
}
let readyOnly = viewStorage.getItem("sentinel.readyOnly") === "true";
function ranking(products) {
  hideAverageTip();
  const now = Date.now();
  // A linked option is created before its own Ozon page has supplied a first
  // price. It is pending, not a free product, so show it as such instead of 0 ₽.
  const averageMethod = displaySettings.averageMode === "checks"
    ? tr("Mean of all checks.", "Среднее по всем замерам.")
    : tr("Each distinct price counts once.", "Каждая уникальная цена учитывается один раз.");
  const waitDays = product => daysRemaining(alertsReadyAt(product, displaySettings, now), now);
  const ranked = products.filter(p => (!alertFilter.size || alertFilter.has(notificationMode(p, now))) && (!readyOnly || waitDays(p) === 0)).sort((a, b) => {
    const aPending = !(Number(a.price) > 0);
    const bPending = !(Number(b.price) > 0);
    if (aPending !== bPending) return aPending ? 1 : -1;
    if (!aPending) {
      const distance = deal(b).score - deal(a).score;
      if (distance) return distance;
    }
    return waitDays(a) - waitDays(b);
  });
  const largestGap = Math.max(
    ...ranked.map((product) => deal(product).relativeGap),
    0.0001,
  );
  const description = tr("Sorted by percentage closeness to each product’s recorded low; ties are ordered by fewest days of waiting left.", "Сортировка по близости к минимуму. При равенстве выше товар, которому осталось меньше дней до конца ожидания.");
  const scoreHeader = tr("Bargain score", "Близость к минимуму");
  return `<section class="ranking"><div class="section-title"><div><h2>${tr("Best bargains now", "Выгодные предложения")}</h2></div>${notificationFilter()}<label class="mode-control"><input type="checkbox" id="readyOnly" ${readyOnly ? "checked" : ""}> ${tr("Warm-up complete only", "Только с завершённым периодом ожидания")}</label></div><div class="table-scroll"><table><thead><tr><th>${tr("Chart", "График")}</th><th>#</th><th>${tr("Product", "Товар")}</th><th>${tr("Current", "Цена сейчас")}</th><th tabindex="0" data-average-tip="${esc(tr(`${averageMethod} Gray up to a saving of ${displaySettings.averageStart}%. Fully green at ${displaySettings.averageFull}% and above.`, `${averageMethod} Серый цвет при снижении до ${displaySettings.averageStart}% включительно или цене выше средней. Чем больше снижение, тем зеленее цвет. Насыщенный зелёный от ${displaySettings.averageFull}%.`))}">${tr("Average price", "Средняя цена")}</th><th>${tr("Record low", "Минимум")}</th><th>${tr("Above low", "Выше минимума")}</th><th aria-sort="descending" tabindex="0" data-tip="${esc(description)}">${scoreHeader} <span aria-hidden="true">↓</span></th><th>${tr("Warm-up", "Период ожидания")}</th><th>${tr("Alerts", "Уведомления")}</th></tr></thead><tbody>${ranked
    .map((p, i) => {
      const pending = !(Number(p.price) > 0);
      const d = deal(p);
      const hue = Math.round(120 * (1 - d.relativeGap / largestGap));
      const score = `${d.score.toFixed(1)}%`;
      const readyAt = alertsReadyAt(p, displaySettings, now);
      const days = daysRemaining(readyAt, now);
      const complete = days === 0;
      const status = days + tr(days === 1 ? " day" : " days", " дн.");
      const scoreFraction = Math.max(0, Math.min(1, (d.score - 50) / 50));
      const scoreHue = 120 * scoreFraction ** 1.65;
      const badgeLightness = 66 + 19 * scoreFraction;
      const scoreStyle = !pending
        ? ` style="background-color:hsl(${scoreHue} 84% ${badgeLightness}%);color:hsl(${scoreHue} 75% 16%)"`
        : "";
      const url = URL.parse(p.url);
      const site = shopName(url);
      const label = tr(`Open on ${site}`, `Открыть на ${site}`);
      const external = site
        ? `<a class="shop-link" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer" aria-label="${label}" data-tip="${label}">↗</a>` : "<span></span>";
      return `<tr><td><input class="ranking-series" type="checkbox" value="${esc(p.id)}" aria-label="${tr("Show on chart", "Показать на графике")} — ${esc(fullName(p))}" ${selectedIds.has(p.id) ? "checked" : ""}></td><td>${i + 1}</td><td><div class="ranking-product"><a class="table-product" href="#product-${p.id}">${nameLabel(productName(p), fullName(p))}</a> ${pinButton(p)} ${external} ${refreshPriceButton(p, true)} <button class="refresh-one" data-remove-product="${esc(p.id)}" data-tip="${tr("Stop tracking", "Перестать отслеживать")}" aria-label="${tr("Stop tracking", "Перестать отслеживать")} — ${esc(fullName(p))}">×</button></div></td><td><b>${pending ? tr("Checking…", "Проверяем…") : rubles(p.price)}</b></td>${averagePriceCell(p)}<td>${pending ? "—" : rubles(d.low)}</td><td class="above-low"${pending ? "" : ` style="color:hsl(${hue} 68% 46%)"`}>${pending ? tr("Awaiting price", "Ожидаем цену") : d.gap ? `+${rubles(d.gap)}` : tr("At record low", "Минимальная цена")}</td><td>${pending ? `<span class="tag">${tr("Pending", "В очереди")}</span>` : `<span class="tag good"${scoreStyle}>${score}</span>`}</td><td><span class="tag ${complete ? "good" : ""}">${status}</span></td><td>${alertControl(p)}</td></tr>`;
    })
    .join("") || `<tr><td colspan="10">${tr("No products match the selected filters.", "Нет товаров, подходящих под выбранные фильтры.")}</td></tr>`}</tbody></table></div></section>`;
}
let rankingTimer;
function updateRanking(products) {
  clearTimeout(rankingTimer);
  const panel = $("#ranking");
  const positions = [".ranking", ".table-scroll"].map(selector => {
    const el = panel.querySelector(selector);
    return { selector, top: el?.scrollTop || 0, left: el?.scrollLeft || 0 };
  });
  panel.innerHTML = ranking(products);
  for (const { selector, top, left } of positions)
    panel.querySelector(selector)?.scrollTo(left, top);
  const now = Date.now();
  const remaining = products.map(p => alertsReadyAt(p, displaySettings, now) - now).filter(ms => ms > 0);
  if (remaining.length) rankingTimer = setTimeout(() => updateRanking(products),
    Math.min(...remaining.map(ms => (ms - 1) % dayInMs + 1)));
}
let pauseExpiryTimer;
async function render() {
  syncRangeLabel();
  const state = await getState(),
    allProducts = Object.values(state.products),
    terms = searchTerms($("#search").value),
    products = allProducts.filter(p => {
      const name = [p.title, p.groupTitle, p.variantLabel, p.id].join(" ").toLowerCase().replaceAll("ё", "е");
      return terms.some(term => name.includes(term));
    });
  if (!preferencesLoaded) {
    const { dashboardPrefs = {}, pinnedProductIds = [] } =
      await chrome.storage.local.get(["dashboardPrefs", "pinnedProductIds"]);
    pinnedIds = pinnedProductIds;
    groupSeries = dashboardPrefs.groupSeries !== false;
    manualGroups = (dashboardPrefs.manualGroups || []).filter(group =>
      typeof group?.key === "string" && typeof group.name === "string" && Array.isArray(group.ids));
    selectedIds = new Set(
      dashboardPrefs.selectedIds || allProducts.map((product) => product.id),
    );
    preferencesLoaded = true;
  }
  if (!selectedIds)
    selectedIds = new Set(products.map((product) => product.id));
  displaySettings = state.settings;
  visibleProducts = products;
  catalog = allProducts;
  clearTimeout(pauseExpiryTimer);
  const now = Date.now();
  const next = Math.min(...allProducts.map(p => p.alertsPausedUntil).filter(until => until > now));
  if (Number.isFinite(next)) pauseExpiryTimer = setTimeout(() => {
    render();
    if (alertDialog.open) loadPriceAlerts();
  }, Math.min(next - now + 1, 2147483647));
  showPinned();
  clearTimeout(rankingTimer);
  applyTheme(state.settings.theme);
  const total = allProducts.length;
  $("#subtitle").textContent = tr(`${total} product${total === 1 ? "" : "s"} watched`, `Отслеживается ${total} ${({one:"товар", few:"товара"})[new Intl.PluralRules("ru").select(total)] || "товаров"}`);
  $("#clearSearch").ariaLabel = tr("Clear search", "Очистить поиск");
  if (!products.length) {
    $("#overview").innerHTML = "";
    hideChartTooltip();
    comparisonChart?.destroy();
    comparisonChart = null;
    $("#ranking").innerHTML = "";
    $("#overview").replaceChildren($("#empty").content.cloneNode(true));
    if (allProducts.length) {
      $("#overview").textContent = tr("Try another name or SKU.", "Введите другое название или артикул.");
    }
    return;
  }
  refreshOverview();
  updateRanking(products);
}
const tooltip = $("#tooltip");
let hideTimer;
let confirmingDeletion = false;
function hideChartTooltip() {
  clearTimeout(hideTimer);
  confirmingDeletion = false;
  tooltip.hidden = true;
}
function scheduleTooltipHide() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (!confirmingDeletion && !tooltip.matches(":hover, :focus-within")) hideChartTooltip();
  }, 350);
}
function showChartTooltip({ chart, tooltip: model }) {
  const point = model.dataPoints?.[0];
  if (!model.opacity || !point) {
    scheduleTooltipHide();
    return;
  }
  clearTimeout(hideTimer);
  if (!tooltip.hidden && (confirmingDeletion || tooltip.matches(":hover, :focus-within"))) return;
  const title = document.createElement("strong");
  title.textContent = model.title.join(" ");
  const details = document.createElement("div");
  details.textContent = model.body[0].lines.join("\n");
  const ready = Date.now() >= point.dataset.readyAt;
  const status = document.createElement("div");
  status.className = ready ? "warmup-success" : "warmup-warning";
  status.textContent = ready ? tr("Warm-up complete now", "Период ожидания прошёл")
    : tr("Warm-up until ", "Период ожидания до ") + fmt(point.dataset.readyAt);
  tooltip.replaceChildren(title, details, status);
  const url = URL.parse(point.dataset.productUrl);
  if (shopName(url)) {
    const link = document.createElement("a");
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const site = shopName(url);
    link.textContent = tr(`Open on ${site} ↗`, `Открыть на ${site} ↗`);
    tooltip.append(link);
  }
  const actions = document.createElement("div");
  actions.className = "observation-actions";
  function iconButton(label, path) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "observation-icon";
    button.setAttribute("aria-label", label);
    button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
    return button;
  }
  const remove = iconButton(tr("Delete observation", "Удалить замер"),
    "M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7");
  const hide = iconButton(tr("Hide this product on the chart", "Скрыть этот товар на графике"),
    "M3 3l18 18 M10 5.2A13 13 0 0 1 22 12a18 18 0 0 1-3 3.8 M6.4 6.4A18 18 0 0 0 2 12s3.5 7 10 7a12 12 0 0 0 5-1.2 M10 10a3 3 0 0 0 4 4");
  hide.onclick = () => {
    selectedIds.delete(point.dataset.productId);
    void saveDashboardPreferences();
    refreshOverview();
  };
  function showActions() {
    actions.replaceChildren(remove, hide);
    const product = catalog.find(p => p.id === point.dataset.productId);
    if (product) actions.insertAdjacentHTML("beforeend", pinButton(product, true));
  }
  showActions();
  tooltip.append(actions);
  remove.onclick = () => {
    confirmingDeletion = true;
    const question = document.createElement("div");
    question.textContent = tr("Delete this observation?", "Удалить этот замер?") +
      " " + fmt(point.raw.x) + " · " + rubles(point.raw.price);
    const cancel = document.createElement("button");
    cancel.textContent = tr("Cancel", "Отмена");
    cancel.onclick = () => {
      confirmingDeletion = false;
      showActions();
      remove.focus();
    };
    const confirm = document.createElement("button");
    confirm.textContent = tr("Delete", "Удалить");
    confirm.className = "confirm-delete";
    confirm.onclick = async () => {
      confirm.disabled = cancel.disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({
          type: "DELETE_OBSERVATION", id: point.dataset.productId, at: point.raw.x, price: point.raw.price,
        });
        if (!result?.ok && !result?.missing) throw new Error();
        hideChartTooltip();
        await render();
      } catch {
        question.textContent = tr("Could not delete the observation.", "Не удалось удалить замер.");
        confirm.disabled = cancel.disabled = false;
      }
    };
    actions.replaceChildren(question, cancel, confirm);
    cancel.focus({ preventScroll: true });
    tooltip.style.top = Math.max(4, Math.min(tooltip.offsetTop, innerHeight - tooltip.offsetHeight - 4)) + "px";
  };
  tooltip.hidden = false;
  const rect = chart.canvas.getBoundingClientRect();
  const x = rect.left + model.caretX, y = rect.top + model.caretY;
  const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
  tooltip.style.left = Math.max(4, x + w + 6 < innerWidth ? x + 4 : x - w - 4) + "px";
  tooltip.style.top = Math.max(4, Math.min(y - 12, innerHeight - h - 4)) + "px";
}
tooltip.addEventListener("pointerenter", () => clearTimeout(hideTimer));
tooltip.addEventListener("pointerleave", scheduleTooltipHide);
tooltip.addEventListener("focusout", scheduleTooltipHide);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !tooltip.hidden) hideChartTooltip();
});
const rangeSelect = $("#range");
const rangeChoices = $("#rangeChoices");
let rangeLeaveTimer;
function hideRangeChoices() {
  clearTimeout(rangeLeaveTimer);
  rangeChoices.hidePopover();
}
rangeSelect.addEventListener("pointerenter", event => {
  if (event.pointerType !== "mouse") return;
  clearTimeout(rangeLeaveTimer);
  rangeChoices.replaceChildren(...Array.from(rangeSelect.options, option => {
    const button=document.createElement("button");
    button.type="button";
    button.textContent=option.textContent;
    button.setAttribute("aria-pressed",String(option.selected));
    button.onclick=()=>{
      hideRangeChoices();
      rangeSelect.value=option.value;
      rangeSelect.dispatchEvent(new Event("change"));
    };
    return button;
  }));
  rangeChoices.showPopover({source:rangeSelect});
});
for (const control of [rangeSelect,rangeChoices]) {
  control.addEventListener("pointerleave",()=>{rangeLeaveTimer=setTimeout(hideRangeChoices,180);});
  control.addEventListener("pointerenter",()=>clearTimeout(rangeLeaveTimer));
}
rangeSelect.addEventListener("pointerdown",hideRangeChoices);
rangeSelect.addEventListener("keydown",hideRangeChoices);
const rangeKey = "sentinel.dashboardRange";
const zoomKey = "sentinel.dashboardZoom";
const savedRange = viewStorage.getItem(rangeKey);
let presetRange = Array.from(rangeSelect.options).some(option => option.value === savedRange)
  ? savedRange : rangeSelect.value;
try {
  const zoom = JSON.parse(viewStorage.getItem(zoomKey));
  if (Number.isFinite(zoom?.min) && Number.isFinite(zoom.max) && zoom.min < zoom.max &&
      zoom.min >= -8.64e15 && zoom.max <= 8.64e15) selectedTimeRange = zoom;
} catch { viewStorage.removeItem(zoomKey); }

function syncRangeLabel() {
  let custom = rangeSelect.querySelector('option[value="custom"]');
  if (!selectedTimeRange) {
    custom?.remove();
    rangeSelect.value = presetRange;
    return;
  }
  const { min, max } = selectedTimeRange;
  const sameDay = new Date(min).toDateString() === new Date(max).toDateString();
  const formatter = new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-GB", {
    dateStyle: "medium", ...(sameDay ? { timeStyle: "short" } : {}),
  });
  if (!custom) {
    custom = new Option("", "custom");
    rangeSelect.add(custom);
  }
  custom.textContent = formatter.formatRange(min, max);
  rangeSelect.value = "custom";
}
function clearZoom() {
  selectedTimeRange = null;
  viewStorage.removeItem(zoomKey);
}
const dateDialog = $("#dateDialog");
const dateStart = $("#dateStart");
const dateEnd = $("#dateEnd");
function dateInputValue(timestamp) {
  const day = new Date(timestamp);
  return new Date(day.getTime() - day.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
dateStart.oninput = () => { dateEnd.min = dateStart.value; };
$("#dateCancel").onclick = () => dateDialog.close();
$("#dateForm").onsubmit = event => {
  event.preventDefault();
  const start = new Date(dateStart.value + "T00:00:00");
  const end = new Date(dateEnd.value + "T00:00:00");
  end.setDate(end.getDate() + 1);
  selectedTimeRange = { min: start.getTime(), max: end.getTime() - 1 };
  viewStorage.setItem(zoomKey, JSON.stringify(selectedTimeRange));
  dateDialog.close();
  render();
};
rangeSelect.addEventListener("change", () => {
  if (rangeSelect.value === "choose") {
    syncRangeLabel();
    const end = selectedTimeRange?.max ?? Date.now();
    const earliest = presetRange === "all"
      ? catalog.reduce((first, p) => (p.history || []).reduce((t, h) => Number.isFinite(Number(h?.at)) ? Math.min(t, Number(h.at)) : t, first), end)
      : end - Number(presetRange) * dayInMs;
    dateStart.value = dateInputValue(selectedTimeRange?.min ?? earliest);
    dateEnd.value = dateInputValue(end);
    dateEnd.min = dateStart.value;
    // Open after Chrome has finished dismissing the select picker.
    requestAnimationFrame(() => dateDialog.showModal());
    return;
  }
  if (rangeSelect.value === "custom") return;
  presetRange = rangeSelect.value;
  clearZoom();
  viewStorage.setItem(rangeKey, presetRange);
  render();
});
const searchInput = $("#search");
const searchKey = "sentinel.dashboardSearch";
searchInput.value = viewStorage.getItem(searchKey) ?? "";
function clearSearch() {
  searchInput.value = "";
  viewStorage.removeItem(searchKey);
}
$("#clearSearch").onclick = () => {
  clearSearch();
  searchInput.focus();
  render();
};
searchInput.addEventListener("input", () => {
  if (searchInput.value) viewStorage.setItem(searchKey, searchInput.value);
  else viewStorage.removeItem(searchKey);
  render();
});
$("#pinned").addEventListener("click", event => {
  const badge = event.target.closest("[data-pinned-id]");
  if (!badge) return;
  const id = badge.dataset.pinnedId;
  const adding = !selectedIds.has(id);
  if (adding) selectedIds.add(id);
  else selectedIds.delete(id);
  void saveDashboardPreferences();
  if (adding && !visibleProducts.some(p => p.id === id)) {
    clearSearch();
    void render();
  } else {
    refreshOverview();
  }
});
document.addEventListener("click", async event => {
  const link = event.target.closest("a");
  const href = link?.getAttribute("href");
  if (!href?.startsWith("#product-")) return;
  event.preventDefault();
  void openProduct(href.slice(9));
});
document.addEventListener("click", async event => {
  const button = event.target.closest("[data-alert-mode]");
  if (!button) return;
  const group = button.closest("[data-product-alerts]");
  const mode = button.dataset.alertMode;
  const duration = group.querySelector("input");
  if (mode === "pause" && !duration.reportValidity()) return;
  button.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({
      type: "PRODUCT_ALERTS", id: group.dataset.productAlerts, enabled: mode === "on",
      permanent: mode === "off", days: duration.valueAsNumber,
    });
    if (!result?.ok) throw new Error();
  } catch {
    group.querySelector("[role=status]").textContent = tr("Could not save", "Не удалось сохранить");
  } finally {
    button.disabled = false;
  }
});
document.addEventListener("change", (event) => {
  if (!event.target.matches(".series-toggle input, .family-toggle input, .ranking-series")) return;
  const inputs = event.target.closest(".family-toggle")
    ? event.target.closest(".series-family").querySelectorAll(".series-toggle input")
    : [event.target];
  for (const input of inputs) {
    if (event.target.checked) selectedIds.add(input.value);
    else selectedIds.delete(input.value);
  }
  saveDashboardPreferences();
  refreshOverview();
});
document.addEventListener("change", async (event) => {
  if (event.target.id === "readyOnly") {
    readyOnly = event.target.checked;
    viewStorage.setItem("sentinel.readyOnly", String(readyOnly));
    updateRanking(visibleProducts);
    return;
  }
});
document.addEventListener("click", async (event) => {
  const fold = event.target.closest(".family-fold");
  if (fold) {
    const folded = fold.getAttribute("aria-expanded") === "true";
    document.getElementById(fold.getAttribute("aria-controls")).hidden = folded;
    fold.setAttribute("aria-expanded", String(!folded));
    if (folded) localStorage.setItem(fold.dataset.foldKey, "true");
    else localStorage.removeItem(fold.dataset.foldKey);
    return;
  }
  const filter = event.target.closest("[data-alert-filter]");
  if (filter) {
    const mode = filter.dataset.alertFilter;
    if (mode === "all") alertFilter.clear();
    else if (!alertFilter.delete(mode)) alertFilter.add(mode);
    if (alertFilter.size === alertModes.length) alertFilter.clear();
    await viewStorage.setItem(filterKey, [...alertFilter].join(","));
    updateRanking(visibleProducts);
    rankingPanel.querySelector(`[data-alert-filter="${mode}"]`).focus({preventScroll: true});
    return;
  }
  const remove = event.target.closest?.("[data-remove-product]");
  if (remove) {
    const item = catalog.find(p => p.id === remove.dataset.removeProduct);
    if (!item || !confirm(tr(`Stop tracking “${fullName(item)}”? Restore it from Deleted products in Settings.`, `Перестать отслеживать «${fullName(item)}»? Его можно восстановить в настройках из раздела «Удалённые товары».`))) return;
    chrome.runtime
      .sendMessage({ type: "UNTRACK", id: remove.dataset.removeProduct })
      .then(render);
    return;
  }
  if (event.target.closest?.("[data-chart-back]")) {
    previousChartView();
    return;
  }
  if (event.target.closest?.("[data-toggle-grouping]")) {
    groupSeries = !groupSeries;
    await saveDashboardPreferences();
    refreshOverview();
    $("#overview [data-toggle-grouping]").focus({preventScroll: true});
    return;
  }
  const button = event.target.closest?.("[data-series-action]");
  if (!button) return;
  selectedIds =
    button.dataset.seriesAction === "all"
      ? new Set(visibleProducts.map((product) => product.id))
      : new Set();
  saveDashboardPreferences();
  refreshOverview();
});
const setsDialog = $("#chartSets");
const setName = $("#setName");
let savedSets = [];
function drawSets() {
  $("#setsHeading").textContent = tr("Saved chart sets", "Сохранённые наборы");
  $("#closeSets").ariaLabel = tr("Close", "Закрыть");
  const ids = visibleProducts.filter(p => selectedIds.has(p.id)).map(p => p.id);
  setName.placeholder = tr("Set name", "Название набора");
  setName.ariaLabel = setName.placeholder;
  $("#saveSet").textContent = tr("Save selection", "Сохранить выбор") + " (" + ids.length + " " + tr(ids.length===1?"product":"products",({one:"товар",few:"товара"})[new Intl.PluralRules("ru").select(ids.length)] || "товаров") + ")";
  $("#saveSet").disabled = !ids.length || !setName.value.trim();
  $("#setList").innerHTML = savedSets.map(set => {
    const count = catalog.filter(p => set.ids.includes(p.id)).length;
    return `<div class="set-row"><button type="button" data-apply-set="${esc(set.key)}" aria-pressed="${count>0 && count===ids.length && ids.every(id=>set.ids.includes(id))}" ${count ? "" : "disabled"}>${esc(set.name)} <small>(${count})</small></button><button type="button" data-delete-set="${esc(set.key)}" aria-label="${tr("Delete set", "Удалить набор")} — ${esc(set.name)}" data-tip="${tr("Delete set", "Удалить набор")}">×</button></div>`;
  }).join("");
}
let closeSetsTimer;
let setsPinned = false;
function leaveSets() {
  clearTimeout(closeSetsTimer);
  closeSetsTimer = setTimeout(() => {
    if (!setsPinned && !setsDialog.matches(":hover, :focus-within") && !overviewPanel.querySelector("[data-open-sets]:hover"))
      setsDialog.hidePopover();
  }, 180);
}
async function openSets(button) {
  clearTimeout(closeSetsTimer);
  if (setsDialog.matches(":popover-open")) return;
  setName.value = "";
  setName.setCustomValidity("");
  drawSets();
  setsDialog.showPopover({source: button});
  const { dashboardPrefs } = await chrome.storage.local.get("dashboardPrefs");
  savedSets = dashboardPrefs?.chartSets || [];
  if (setsDialog.matches(":popover-open")) drawSets();
}
overviewPanel.addEventListener("pointerover", event => {
  const button = event.target.closest("[data-open-sets]");
  if (button && event.pointerType === "mouse") void openSets(button);
});
overviewPanel.addEventListener("pointerout", event => {
  if (event.target.closest("[data-open-sets]")) leaveSets();
});
setsDialog.addEventListener("pointerenter", () => clearTimeout(closeSetsTimer));
setsDialog.addEventListener("pointerleave", leaveSets);
setsDialog.addEventListener("beforetoggle", event => {
  if (event.newState === "closed") setsPinned = false;
});
overviewPanel.addEventListener("click", event => {
  const button = event.target.closest("[data-open-sets]");
  if (button) {
    setsPinned = true;
    void openSets(button);
    $("#closeSets").focus({preventScroll:true});
  }
});
$("#closeSets").onclick = () => setsDialog.hidePopover();
setName.oninput = () => { setName.setCustomValidity(""); drawSets(); };
$("#setForm").onsubmit = async event => {
  event.preventDefault();
  const name = setName.value.trim();
  const ids = visibleProducts.filter(p => selectedIds.has(p.id)).map(p => p.id);
  if (!name || !ids.length) return;
  await changeDashboardPrefs(({chartSets = []}) => {
    if (chartSets.some(set => set.name.toLowerCase() === name.toLowerCase())) {
      setName.setCustomValidity(tr("Choose a different name", "Набор с таким названием уже есть"));
      setName.reportValidity();
      return {};
    }
    setName.value = "";
    return { chartSets: [...chartSets, { key: crypto.randomUUID(), name, ids }] };
  });
};
$("#setList").onclick = async event => {
  const button = event.target.closest("button");
  if (!button) return;
  const set = savedSets.find(item => item.key === (button.dataset.applySet || button.dataset.deleteSet));
  if (!set) return;
  if (button.hasAttribute("data-delete-set")) {
    if (confirm(tr("Delete set", "Удалить набор") + " «" + set.name + "»?"))
      await changeDashboardPrefs(({chartSets = []}) => ({chartSets: chartSets.filter(item => item.key !== set.key)}));
    return;
  }
  selectedIds = new Set(catalog.filter(p => set.ids.includes(p.id)).map(p => p.id));
  if (visibleProducts.filter(p => selectedIds.has(p.id)).length < selectedIds.size) clearSearch();
  setsDialog.hidePopover();
  await saveDashboardPreferences();
  await render();
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.dashboardPrefs && setsDialog.matches(":popover-open")) {
    savedSets = changes.dashboardPrefs.newValue?.chartSets || [];
    drawSets();
  }
});
$("#settings").onclick = () => $("#settingsDialog").showModal();
$("#closeSettings").onclick = () => $("#settingsDialog").close();
function elapsedLabel(timestamp) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (!minutes) return tr("just now", "только что");
  if (minutes < 60) return minutes + tr(" min ago", " мин назад");
  if (minutes < 1440) return Math.floor(minutes / 60) + tr(" h ago", " ч назад");
  return Math.floor(minutes / 1440) + tr(" d ago", " д назад");
}
async function updateCheckSchedule() {
  const [{ lastFullCheckStartedAt,headlessEnabled,helperNext,helperOffline,settings,tabRetry,helperRetryAt }, alarm] = await Promise.all([
    chrome.storage.local.get(["lastFullCheckStartedAt","headlessEnabled","helperNext","helperOffline","settings","tabRetry","helperRetryAt"]), chrome.alarms.get("price-check")
  ]);
  const [last, next, retry] = $("#checkSchedule").children;
  last.textContent = tr("Last check", "Последняя проверка") + ": " + (lastFullCheckStartedAt ? elapsedLabel(lastFullCheckStartedAt) : "—");
  if (lastFullCheckStartedAt) last.dataset.tip = fmt(lastFullCheckStartedAt);
  else delete last.dataset.tip;
  const deadline = Math.min(tabRetry?.deadline ?? Infinity, alarm?.scheduledTime ?? Infinity);
  const retryAt = headlessEnabled ? helperRetryAt : tabRetry && (deadline + tabRetry.finished) / 2;
  retry.hidden = !retryAt || settings?.backgroundChecks === false || (headlessEnabled ? helperOffline || Date.now() >= helperNext : Date.now() >= deadline);
  if (!retry.hidden) {
    const remaining = Math.max(0, Math.ceil((retryAt - Date.now()) / 60000));
    retry.textContent = remaining ? tr("Retry in ", "Повтор ошибок через ") + remaining + tr(" min", " мин") : tr("Retry due now", "Пора повторить проверку ошибок");
    retry.dataset.tip = fmt(retryAt);
  }
  if(headlessEnabled && (helperOffline || settings?.backgroundChecks===false)){
    next.textContent=helperOffline?tr("Helper offline","Помощник недоступен"):tr("Not scheduled","Не запланирована");
    return;
  }
  const due=headlessEnabled && helperNext ? helperNext : alarm?.scheduledTime;
  const minutes = Math.max(0, Math.ceil(((due ?? 0) - Date.now()) / 60000));
  const hours = Math.floor(minutes / 60);
  const remaining = (hours ? hours + tr(" h ", " ч ") : "") + minutes % 60 + tr(" min", " мин");
  next.textContent = alarm ? tr("Next in ", "Следующая через ") + remaining : tr("Not scheduled", "Не запланирована");
}
void updateCheckSchedule();
setInterval(updateCheckSchedule, 10000);
document.addEventListener("languagechange", updateCheckSchedule);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.lastFullCheckStartedAt || changes.settings || changes.tabRetry || changes.helperRetryAt || changes.helperNext || changes.headlessEnabled || changes.helperOffline)) void updateCheckSchedule();
});
let requestingCheck = false;
function updateRefreshButton(busy) {
  const button = $("#refresh");
  button.disabled = busy;
  button.setAttribute("aria-busy", String(busy));
  button.ariaLabel = button.dataset.tip = busy
    ? tr("Checking prices", "Идёт проверка цен")
    : tr("Check open tabs", "Проверить вкладки");
}
$("#refresh").onclick = async () => {
  requestingCheck = true;
  updateRefreshButton(true);
  const response=await chrome.runtime.sendMessage({ type: "REFRESH" }).catch(()=>null);
  requestingCheck = false;
  if(response?.ok===false) alert(tr("Check the helper in Settings","Проверьте подключение помощника в настройках"));
  setTimeout(() => {
    void loadRun();
    render();
  }, 800);
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.driveReplica && (changes.dashboardPrefs || Object.keys(changes).some(isViewKey))) {
    location.reload();
    return;
  }
  if (area === "local" && changes.pinnedProductIds) {
    pinnedIds = changes.pinnedProductIds.newValue ?? [];
    showPinned();
    for (const button of document.querySelectorAll("[data-pin-id]")) {
      const p = catalog.find(item => item.id === button.dataset.pinId);
      if (p && pinnedIds.includes(p.id) !== (button.getAttribute("aria-pressed") === "true")) {
        button.outerHTML = pinButton(p, button.classList.contains("observation-icon"));
      }
    }
  }
  if (area === "local" && (changes.products || changes.settings)) render();
});
document.addEventListener("languagechange", render);
async function openRequestedChart() {
  if (!location.hash.startsWith("#chart=")) return;
  const id = new URLSearchParams(location.hash.slice(1)).get("chart");
  history.replaceState(null, "", location.pathname + location.search);
  document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
  await openProduct(id);
}
window.addEventListener("hashchange", openRequestedChart);
render().then(openRequestedChart);


const alertDialog = document.createElement("dialog");
alertDialog.className = "price-alert-list";
alertDialog.setAttribute("aria-labelledby", "priceAlertsTitle");
alertDialog.setAttribute("closedby", "any");
document.body.append(alertDialog);

function alertControl(product, days = displaySettings.pauseDays) {
  const active = notificationMode(product);
  const until = product.alertsPausedUntil;
  const note = active === "pause"
    ? `<small class="pause-until">${tr("Until ", "До ")}${fmt(until)}</small>` : "";
  const action = (mode, label, tip) => `<button type="button" data-alert-mode="${mode}" aria-pressed="${mode === active}" data-tip="${tip}">${label}</button>`;
  return `<div class="alert-controls" data-product-alerts="${esc(product.id)}" role="group" aria-label="${esc(fullName(product))}">
    ${action("on", tr("On", "Вкл"), tr("Enable notifications", "Включить уведомления"))}
    ${action("off", tr("Off", "Выкл"), tr("Turn off indefinitely", "Выключить бессрочно"))}
    <span class="alert-pause">
      ${action("pause", tr("Pause for", "Пауза на"), tr("Pause for the specified number of days", "Выключить на указанный срок"))}
      <label><input type="number" min="1" max="3650" required value="${Number(days)}" aria-label="${tr("Pause duration in days", "Срок паузы в днях")}"> ${tr("days", "дн.")}</label>
    </span>
    <small role="status"></small></div>${note}`;
}
function showPriceAlert(entry, products, pauseDays) {
  if (typeof entry === "string") return `<tr><td colspan="4">${esc(entry)}</td></tr>`;
  const url = URL.parse(entry.url);
  const safeLink = shopName(url);
  const name = safeLink
    ? `<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(entry.title)} ↗</a>`
    : esc(entry.title);
  const signals = [];
  if (entry.targetHit) signals.push(tr("Target reached", "Цель достигнута") + ` · ${rubles(entry.target)}`);
  if (entry.nearLow) {
    const gap = entry.price - entry.min;
    signals.push(gap > 0
      ? tr("Above minimum by ", "Выше минимума на ") + rubles(gap)
      : tr("At record low", "По минимальной цене"));
  }
  return `<tr><td class="alert-product">${name}
    <div class="alert-signals">${(signals.length ? signals : [entry.reason]).map(label => `<span>${esc(label)}</span>`).join("")}</div></td>
    <td><strong>${rubles(entry.price)}</strong></td><td>${entry.average > 0 ? rubles(Math.round(entry.average)) : "—"}</td>
    <td>${Object.hasOwn(products, entry.id) ? alertControl(products[entry.id], pauseDays) : "—"}</td></tr>`;
}
let alertHistoryMode = false;
let selectedAlertDay;
let alertRenderVersion = 0;
let midnightRefresh;
alertDialog.addEventListener("close", () => {
  clearTimeout(midnightRefresh);
  alertRenderVersion++;
});
const localDay = at => new Date(at).toLocaleDateString("sv-SE");
async function loadPriceAlerts(open = false) {
  if (!open && !alertDialog.open) return;
  if (open) { alertHistoryMode = false; selectedAlertDay = undefined; }
  const version = ++alertRenderVersion;
  await migrateLastAlert();
  const [keys, { products, settings }] = await Promise.all([alertKeys(), getState()]);
  const today = localDay(Date.now());
  const days = [...new Set(keys.map(key => localDay(alertTime(key))))];
  const day = alertHistoryMode && days.includes(selectedAlertDay) ? selectedAlertDay
    : alertHistoryMode ? days[0] : today;
  const shown = keys.filter(key => localDay(alertTime(key)) === day);
  const batches = await chrome.storage.local.get(shown);
  if (version !== alertRenderVersion) return;
  const idsForBatch = entries => new Set(entries.map(entry => entry?.id).filter(id => Object.hasOwn(products, id)));
  const formatDay = value => new Intl.DateTimeFormat(language, {dateStyle:"long"}).format(new Date(value + "T12:00:00"));
  alertDialog.innerHTML = `<div class="alert-heading"><div><h2 id="priceAlertsTitle">${tr("Price alerts", "Ценовые уведомления")}</h2>
    <div class="alert-period"><button type="button" data-mode="today" aria-pressed="${!alertHistoryMode}">${tr("Today","Сегодня")}</button>
    <button type="button" data-mode="history" aria-pressed="${alertHistoryMode}">${tr("History","История")}</button>
    ${alertHistoryMode && days.length ? `<select aria-label="${tr("Notification date","Дата уведомлений")}">${days.map(d => `<option value="${d}" ${d===day?"selected":""}>${formatDay(d)}</option>`).join("")}</select>` : ""}</div></div>
    <div class="alert-heading-actions"><button type="button" data-alert-close aria-label="${tr("Close", "Закрыть")}">×</button></div></div>
    ${shown.filter(key => batches[key]?.length).map(key => `<table class="alert-prices"><caption>${fmt(alertTime(key))} · ${tr("Products", "Товаров")}: ${batches[key].length} <button type="button" data-alert-chart="${esc(key)}" ${idsForBatch(batches[key]).size ? "" : "disabled"}>${tr("Show on chart", "Показать товары на графике")}</button></caption><thead><tr><th scope="col">${tr("Product", "Товар")}</th><th scope="col">${tr("Price at notification", "Цена при уведомлении")}</th><th scope="col">${tr("Average price", "Средняя цена")}</th><th scope="col">${tr("Alerts", "Уведомления")}</th></tr></thead>
    <tbody>${batches[key].map(entry => showPriceAlert(entry, products, settings.pauseDays)).join("")}</tbody></table>`).join("") || `<p class="alert-empty">${alertHistoryMode ? tr("No price alerts yet.", "История уведомлений пуста.") : tr("No price alerts today.", "Сегодня ценовых уведомлений пока нет.")}</p>`}`;
  for (const button of alertDialog.querySelectorAll("[data-mode]")) button.onclick = () => {
    alertHistoryMode = button.dataset.mode === "history";
    loadPriceAlerts();
  };
  const picker = alertDialog.querySelector("select");
  if (picker) picker.onchange = () => { selectedAlertDay = picker.value; loadPriceAlerts(); };
  clearTimeout(midnightRefresh);
  const midnight = new Date();
  midnight.setHours(24, 0, 0, 0);
  midnightRefresh = setTimeout(() => loadPriceAlerts(), midnight - Date.now() + 10);
  for (const button of alertDialog.querySelectorAll("[data-alert-chart]")) button.onclick = async () => {
    const chartIds = idsForBatch(batches[button.dataset.alertChart]);
    alertDialog.close();
    selectedIds = chartIds;
    if (visibleProducts.filter(p => chartIds.has(p.id)).length < chartIds.size) clearSearch();
    await saveDashboardPreferences();
    await render();
    overviewPanel.scrollIntoView({block: "start"});
  };
  alertDialog.querySelector("[data-alert-close]").onclick = () => alertDialog.close();
  if (!alertDialog.open) alertDialog.showModal();
}
$("#priceAlerts").onclick = () => loadPriceAlerts(true);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && alertDialog.open && (changes.products || changes.settings || Object.keys(changes).some(isAlertKey))) loadPriceAlerts();
});
document.addEventListener("languagechange", () => loadPriceAlerts());
loadPriceAlerts(location.hash === "#price-alerts");

let idleTitle=document.title;
const runBox=$("#checkRun");
let currentRun, currentEngine;
const runControls=$("#runControls"), pauseRun=$("#pauseRun"), cancelRun=$("#cancelRun");
runControls.onclick=async event=>{
  const button=event.target.closest("button");
  if(!button || !currentRun || currentRun.finished) return;
  const action=button===cancelRun ? "cancel" : currentRun.paused ? "resume" : "pause";
  pauseRun.disabled=cancelRun.disabled=true;
  try {
    const result=await chrome.runtime.sendMessage({type:"CONTROL_CHECK",engine:currentEngine,started:currentRun.started,action});
    if(!result?.ok) throw Error();
  } catch {
    alert(tr("Could not change the check state.", "Не удалось изменить состояние проверки."));
  } finally {
    pauseRun.disabled=cancelRun.disabled=false;
    await loadRun();
  }
};
function runSummary(r) {
  return `<span class="run-success">${tr("Checked ","Проверено ")}${Number(r.done)}${tr(" of "," из ")}${Number(r.total)}</span>`
    + (r.unavailable?.length ? ` <span class="run-warning">${tr("Out of stock: ","Нет в наличии: ")}${r.unavailable.length}</span>` : "")
    + (r.failed ? ` <span class="run-danger">${tr("Errors: ","Ошибок: ")}${Number(r.failed)}</span>` : "");
}
function drawRun(){
  const r=currentRun;
  runBox.hidden=!r?.total;
  const active=!!r?.total && !r.finished;
  updateRefreshButton(requestingCheck || active);
  $("#refresh").classList.toggle("check-paused",active && !!r.paused);
  runControls.hidden=!active;
  pauseRun.textContent=r?.paused ? "▶" : "Ⅱ";
  pauseRun.ariaLabel=pauseRun.dataset.tip=r?.paused ? tr("Resume check","Продолжить проверку") : tr("Pause check","Приостановить проверку");
  cancelRun.ariaLabel=cancelRun.dataset.tip=tr("Cancel check","Отменить проверку");
  if(active && r.paused) $("#refresh").ariaLabel=$("#refresh").dataset.tip=tr("Check paused","Проверка на паузе");
  document.title=r?.total && !r.finished ? r.done+"/"+r.total : idleTitle;
  if(runBox.hidden)return;
  const [label,time,bar]=runBox.children;
  const seconds=Math.max(0,Math.floor(((r.finished||Date.now())-r.started)/1000));
  const parts=[Math.floor(seconds/60)%60,seconds%60];
  if(seconds>=3600)parts.unshift(Math.floor(seconds/3600));
  time.dataset.tip=r.finished?tr("Total check duration","Длительность проверки"):tr("Elapsed since the check started","Прошло с начала проверки");
  time.textContent=parts.map(x=>String(x).padStart(2,"0")).join(":");
  label.innerHTML = runSummary(r);
  if(r.cancelled) label.prepend(tr("Cancelled · ","Отменена · "));
  else if(active && r.paused) label.prepend(tr("Paused · ","Пауза · "));
  label.disabled=!r.failed && !r.unavailable?.length;
  if(!label.disabled)label.dataset.tip=tr("Last check details","Подробности последней проверки");
  else delete label.dataset.tip;
  bar.max=r.total;
  bar.value=r.done;
  bar.setAttribute("aria-label",label.textContent);
  runBox.dataset.complete=String(!!r.finished);
  runBox.dataset.errors=String(!!r.failed);
}
async function loadRun(){
  const {headlessEnabled,helperProgress,helperOffline}=await chrome.storage.local.get(["headlessEnabled","helperProgress","helperOffline"]);
  const {tabProgress}=await chrome.storage.session.get("tabProgress");
  const helper=headlessEnabled && !helperOffline ? helperProgress : null;
  // Keep a running batch visible while a single tab checks another product.
  currentRun=helper && (!helper.finished || !tabProgress ||
    (tabProgress.finished && helper.finished>tabProgress.finished)) ? helper : tabProgress;
  currentEngine=helper && currentRun===helper ? "helper" : "tabs";
  drawRun();
}
chrome.storage.onChanged.addListener((changes,area)=>{
  if((area==="local" && (changes.helperProgress||changes.headlessEnabled||changes.helperOffline))||
    (area==="session" && changes.tabProgress))void loadRun();
});
void loadRun();
document.addEventListener("languagechange",()=>{idleTitle=document.title;drawRun();});
setInterval(()=>{if(currentRun && !currentRun.finished)drawRun();},1000);

const errorReport=$("#errorReport");
errorReport.querySelector("button").onclick=()=>errorReport.close();
runBox.querySelector("button").onclick=async()=>{
  const run=currentRun;
  if(!run?.failed && !run?.unavailable?.length)return;
  const {products, settings}=await getState();
  const rows=$("#errorRows");
  rows.replaceChildren();
  $("#errorTitle").textContent=tr("Last check details","Подробности последней проверки");
  errorReport.querySelector("button").setAttribute("aria-label",tr("Close","Закрыть"));
  const notice=document.createElement("p");
  notice.innerHTML=runSummary(run);
  notice.prepend(fmt(run.started)+" · ");
  rows.append(notice);
  let errors=run.errors||[];
  if(errors.length<run.failed){
    const candidates=run.finished && run.total===Object.keys(products).length
      ? Object.values(products).filter(p=>!errors.some(e=>e.id===p.id) &&
        !(p.history||[]).some(h=>h.at>=run.started && h.at<=run.finished)) : [];
    const note=document.createElement("p");
    note.textContent=tr("This version did not log every failure. ","Для этой проверки сохранились не все подробности. ")+
      (candidates.length?tr("Possible matches are products without a reading during this check.","Предположительные ошибки отмечены по отсутствию замера во время проверки."):
      tr("Details will be available after the next check.","Подробности появятся после следующей проверки."));
    rows.append(note);
    errors=errors.concat(candidates.map(p=>({id:p.id,reason:"missing"})));
  }
  errors=errors.concat(run.unavailable||[]);
  const reasons={
    soldOut:tr("Out of stock","Товар закончился"),
    price:tr("Could not read the price","Не удалось прочитать цену"),
    timeout:tr("Timed out or page closed","Истекло время ожидания или страница закрылась"),
    denied:tr("Store denied access","Магазин отклонил запрос"),
    network:tr("Page failed to load","Не удалось загрузить страницу"),
    variant:tr("Product or variant mismatch","Не удалось подтвердить товар или вариант"),
    tab:tr("Could not open the tab","Не удалось открыть вкладку"),
    url:tr("Invalid product link","Неверная ссылка на товар"),
    missing:tr("Possible failure · no reading","Возможная ошибка · нет замера")
  };
  for(const e of errors){
    const p=products[e.id], site=shopName(URL.parse(p?.url));
    const row=document.createElement("div");
    const title=document.createElement(site?"a":"strong");
    row.className="check-detail-row";
    const name=(p && fullName(p)) || e.id;
    const label=document.createElement("span");
    label.textContent=shortName(name,settings.nameLimit);
    title.append(label);
    title.dataset.tip=name;
    if(site){
      title.href=p.url;title.target="_blank";title.rel="noopener noreferrer";
      title.append(" ↗");
      title.setAttribute("aria-label", name+" · "+tr("Open in a new tab","Открыть в новой вкладке"));
      const icon=document.createElement("span");
      icon.className="market-icon";
      icon.dataset.market=site;
      icon.dataset.tip=site;
      icon.setAttribute("role","img");
      icon.setAttribute("aria-label",site);
      if(site==="Wildberries") icon.textContent="WB";
      row.append(icon);
    }
    const details=document.createElement("small");
    if(e.at) details.append(fmt(e.at)+" · ");
    const reason=document.createElement("span");
    reason.className=e.reason==="soldOut" || e.reason==="missing" ? "run-warning" : "run-danger";
    reason.textContent=reasons[e.reason]||tr("Check failed","Проверка не удалась");
    details.append(reason);
    row.append(title,details);
    rows.append(row);
  }
  errorReport.showModal();
};
