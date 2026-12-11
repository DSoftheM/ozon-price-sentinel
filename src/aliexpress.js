const marketplaceAdapter = (() => {
  function identity() {
    const item = location.pathname.match(/^\/item\/(\d+(?:_\d+)?)\.html$/)?.[1];
    if (!item) return null;
    const url = new URL(location.origin + location.pathname);
    const sku = new URLSearchParams(location.search).get("sku_id");
    if (sku && !/^\d+$/.test(sku)) return null;
    if (sku) url.searchParams.set("sku_id", sku);
    const groupId = "ali-" + item;
    return {variantId: sku ? groupId + "-" + sku : groupId, groupId, sku, url:url.href};
  }
  function extract() {
    const key = identity();
    const title = document.querySelector("h1")?.textContent.trim();
    if (!key || !title) return null;
    const prices = document.querySelectorAll('[class*="SnowPrice__mainM__"], [class*="SnowPrice__mainS__"], [class*="StickyOfferPrice__price__"]');
    for (const el of prices) {
      if (!el.getClientRects().length) continue;
      const match = el.textContent.trim().match(/^(\d[\d\s]*(?:[.,]\d{1,2})?)\s*₽$/);
      if (!match) continue;
      const price = Number(match[1].replace(/\s/g,"").replace(",","."));
      if (!(price > 0)) continue;
      const variant = [...document.querySelectorAll('[class*="SkuPropertyItem__propNameWrap__"]')]
        .map(row => row.textContent.trim()).join(", ");
      return {variantId:key.variantId, variantUrl:true, url:key.url, groupId:key.groupId,
        groupTitle:title, title, variantLabel:variant || (key.sku ? "SKU " + key.sku : ""), price};
    }
    return null;
  }
  return { identity, extract };
})();
