const marketplaceAdapter = (() => {
  function identity() {
    const article = location.pathname.match(/^\/catalog\/(\d+)\/detail\.aspx\/?$/i)?.[1];
    if (!article) return null;
    const url = new URL(location.pathname, location.origin);
    const size = new URLSearchParams(location.search).get("size");
    if (size && !/^\d+$/.test(size)) return null;
    if (size) url.searchParams.set("size", size);
    const groupId = "wb-" + article;
    return { variantId: size ? groupId + "-" + size : groupId, groupId, size, url: url.href };
  }

  const popupSelector = '[class*="priceDetailsPopup"]';
  const regularPrice = '[class*="finalPriceWrap"] [class*="finalPriceBlock"] h2';
  let pendingRead;
  async function detailPrice(root) {
    const existing = document.querySelector(popupSelector);
    const button = root.querySelector('button[data-testid="product-price-wallet"]');
    if (!existing && !button) return null;
    if (!existing) button.click();
    let popup;
    try {
      for (let i = 0; i < 12; i++) {
        popup = document.querySelector(popupSelector);
        const price = popup?.querySelector(regularPrice);
        if (price && /без\s+WB\s+Кошелька/i.test(price.closest('[class*="finalPriceWrap"]').textContent))
          return price.textContent;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return null;
    } finally {
      if (!existing && popup) {
        const container = popup.closest('[role="dialog"]') || popup.parentElement?.parentElement;
        container?.querySelector('button.popup__close, button[aria-label="Close"]')?.click();
      }
    }
  }

  async function extract() {
    const key = identity();
    const root = document.querySelector(".product-page") || document;
    const title = (root.querySelector('[class*="productHeader"] h2[class*="productTitle"]') || root.querySelector("h1"))?.textContent.trim();
    if (!key || !title) return null;
    const prices = root.querySelectorAll('[class*="priceBlockFinalPrice"], .price-block__final-price');
    const amounts = [...prices].filter(el => el.getClientRects().length && !el.closest("del, s, .product-card")).map(el => el.textContent);
    if (!amounts.length) {
      pendingRead ??= detailPrice(root).finally(() => { pendingRead = null; });
      const value = await pendingRead;
      if (value && identity()?.variantId === key.variantId) amounts.push(value);
    }
    for (const amount of amounts) {
      const match = amount.trim().match(/^(\d[\d\s]*(?:[.,]\d{1,2})?)\s*₽$/);
      if (!match) continue;
      const price = Number(match[1].replace(/\s/g, "").replace(",", "."));
      if (price > 0) return {
        variantId: key.variantId, groupId: key.groupId, variantUrl: true, url: key.url,
        title, groupTitle: title, variantLabel: key.size ? "SKU " + key.size : "", price
      };
    }
    return null;
  }
  return { identity, extract };
})();
