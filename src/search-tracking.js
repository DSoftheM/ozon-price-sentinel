(async () => {
  const ozon = location.hostname.endsWith("ozon.ru");
  const ali = location.hostname === "aliexpress.ru";
  const path = ozon ? /\/product\/(?:[^/]+-)?(\d+)\/?$/ : ali ? /^\/item\/(\d+(?:_\d+)?)\.html$/ : /^\/catalog\/(\d+)\/detail\.aspx\/?$/;
  const links = ozon ? 'a[href*="/product/"]' : ali ? 'a[href*="/item/"]' : 'a[href*="/detail.aspx"]';
  const option = ali ? "sku_id" : "size";
  const cardSelector = '.tile-root, [data-index], article, .product-card, [class*="ProductCard__container"]';
  const index = new Map();
  const related = new Set();
  const aspectLinks = '[data-widget="universalAspects"] a[href*="/product/"]';
  let english, frame;
  function rebuild(products = {}) {
    index.clear();
    related.clear();
    for (const product of Object.values(products)) {
      const url = URL.parse(product.url);
      if (!url || url.hostname.replace(/^www\./, "") !== location.hostname.replace(/^www\./, "")) continue;
      const article = url.pathname.match(path)?.[1];
      if (!article) continue;
      if (ozon && Array.isArray(product.ozonSiblingSkus)) {
        for (const sku of product.ozonSiblingSkus) related.add(sku);
      }
      if (!index.has(article)) index.set(article, new Set());
      index.get(article).add(ozon ? "" : url.searchParams.get(option) || "");
    }
  }
  function isListing() {
    return ozon ? /^\/(search|category)(\/|$)/.test(location.pathname)
      : ali ? /^\/(wholesale|category|af|search|popular)(\/|$)/.test(location.pathname)
      : location.pathname.startsWith("/catalog/") && !path.test(location.pathname);
  }
  function decorate() {
    frame = 0;
    const marks = new Map();
    const listing = isListing();
    const detail = ozon && path.test(location.pathname);
    if ((listing || detail) && index.size) {
      for (const link of document.querySelectorAll(listing ? links : aspectLinks)) {
        if (link.hostname.replace(/^www\./, "") !== location.hostname.replace(/^www\./, "")) continue;
        const sku = link.pathname.match(path)?.[1];
        const variants = index.get(sku);
        if (!variants && !(listing && related.has(sku))) continue;
        const variant = ozon ? "" : new URLSearchParams(link.search).get(option) || "";
        if (variant && !variants?.has(variant)) continue;
        const card = listing ? link.closest(cardSelector) || link : link;
        const label = variants?.has(variant) ? (english ? "Tracking" : "Отслеживается")
          : (english ? "Tracking a variant" : "Отслеживается вариант");
        marks.set(card, "✓ " + label);
      }
    }
    for (const el of document.querySelectorAll("[data-ops-tracking]")) {
      if (!marks.has(el)) { delete el.dataset.opsTracking; el.classList.remove("ops-badge-anchor"); }
    }
    for (const [el, label] of marks) {
      if (el.dataset.opsTracking === label) continue;
      if (getComputedStyle(el).position === "static") el.classList.add("ops-badge-anchor");
      el.dataset.opsTracking = label;
    }
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(decorate);
  }
  const observer = new MutationObserver(schedule);
  function route() {
    observer.disconnect();
    if (isListing() || (ozon && path.test(location.pathname))) observer.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:["href"]});
    schedule();
  }
  const state = await chrome.storage.local.get(["products", "language"]);
  english = state.language === "en";
  rebuild(state.products);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(changes.products || changes.language)) return;
    if (changes.products) rebuild(changes.products.newValue);
    if (changes.language) english = changes.language.newValue === "en";
    schedule();
  });
  window.navigation?.addEventListener("currententrychange", route);
  route();
})();
