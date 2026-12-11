import { viewStorage, viewReady } from "./view-storage.js";
await viewReady;
// Chrome's native resize grip sets an inline height only on the element
// dragged by the user. Content updates and window resizes do not set it.
const panels = [
  ["ranking-section", "#ranking .ranking"],
  ["chart-horizontal", "#overview .overview:has(.legend-scroll) .comparison-chart"],
  ["chart", "#overview .comparison-chart"],
  ["bargains", "#ranking .table-scroll"],
  ["ready", '#alert-readiness [data-group="ready"] .table-scroll'],
  ["waiting", '#alert-readiness [data-group="waiting"] .table-scroll'],
  ["products", "#products"],
];

export function initPanelSizes(root) {
  const prefix = "sentinel.panelHeight.";
  const observer = new MutationObserver(records => {
    for (const element of new Set(records.map(record => record.target))) {
      if (!element.isConnected || !element.style.height.endsWith("px")) continue;
      const panel = panels.find(([, selector]) => element.matches(selector));
      if (!panel) continue;
      const [key] = panel;
      const height = element.style.height;
      root.style.setProperty("--panel-" + key, height);
      if (viewStorage.getItem(prefix + key) !== height)
        viewStorage.setItem(prefix + key, height);
    }
  });
  for (const [key] of panels) {
    const height = viewStorage.getItem(prefix + key);
    if (height && /^\d+(?:\.\d+)?px$/.test(height))
      root.style.setProperty("--panel-" + key, height);
  }
  observer.observe(root, {subtree: true, attributes: true, attributeFilter: ["style"]});
}
