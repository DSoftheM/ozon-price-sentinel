(async () => {
  let language = (await chrome.storage.local.get("language")).language;
  const ru = () => language !== "en";
  const tr = (en, russian) => ru() ? russian : en;
  const {extract, soldOutCard, pause, baseId, variantOptions} = ozonReader;
  function send(manualCheck = false) {
    const product = extract();
    if (product) chrome.runtime.sendMessage({ type: "PRODUCT_SEEN", product, manualCheck });
    return product;
  }
  function noPrice(id=baseId()){
    return chrome.runtime.sendMessage({type:soldOutCard()?"SOLD_OUT_WITHOUT_PRICE":"CHECK_WITHOUT_PRICE",id});
  }
  async function extractVariant(variant, manualCheck = false) {
    const option = variantOptions().find(
      (item) =>
        item.label === variant.variantLabel ||
        item.value === variant.variantValue,
    );
    if (!option && soldOutCard()) {
      await noPrice(variant.id);
      return;
    }
    if (option) {
      option.button.click();
      await pause(900);
    }
    const product = extract();
    if (product)
      chrome.runtime.sendMessage({
        type: "PRODUCT_SEEN", manualCheck,
        product: {
          ...product,
          ...variant,
          inStock: product.inStock,
          price: product.price,
          image: product.image || variant.image,
        },
      });
    else await noPrice(variant.id);
  }
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "EXTRACT" && !send(msg.manualCheck) && soldOutCard()) void noPrice();
    if (msg.type === "EXTRACT_VARIANT") extractVariant(msg.product, msg.manualCheck);
  });
  // Ozon may render dynamically. Regular tabs get one safe retry. An invisible
  // background check gets several retries because its price card can hydrate much
  // later; those retries stop as soon as a real price is found and the tab closes.
  async function checkPage() {
    if (send()) return;
    const { active } = await chrome.runtime.sendMessage({ type: "IS_BACKGROUND_CHECK" }) || {};
    if (!active) {
      setTimeout(() => { if (!send() && soldOutCard()) void noPrice(); }, 2500);
      return;
    }
    if (soldOutCard()) {
      await pause(400);
      if (!send()) await noPrice();
      return;
    }
    let soldOutSince = null;
    for (const delay of [400, 600, 1000, 1500, 2000, 3000, 4000, 5000, 5000]) {
      await pause(delay);
      if (send()) return;
      if (!soldOutCard()) {
        soldOutSince = null;
        continue;
      }
      soldOutSince ??= Date.now();
      if (Date.now() - soldOutSince >= 1500) {
        await noPrice();
        return;
      }
    }
    await noPrice();
  }
  checkPage().catch(() => {});
  const button = document.createElement("button");
  button.className = "ops-track";
  const status = document.createElement("span");
  status.className = "ops-track ops-tracked";
  status.setAttribute("role", "status");
  const chart = document.createElement("button");
  chart.type = "button";
  chart.className = "ops-chart";
  const trackedIds = new Map();
  const pageKey = path => path.match(/\/product\/(?:[^/]+-)?(\d+)\/?$/)?.[1] || path.replace(/\/$/, "");
  const untrack = createUntrackButton(() => trackedIds.get(pageKey(location.pathname)), tr);
  function updateTrackLabel() {
    const tracked = trackedIds.has(pageKey(location.pathname));
    button.hidden = tracked;
    status.hidden = chart.hidden = untrack.hidden = !tracked;
    labelProductActions(button, status, chart, untrack, tr);
  }
  function syncProducts(products = {}) {
    trackedIds.clear();
    for (const id of Object.keys(products)) trackedIds.set(id, id);
    for (const [id, product] of Object.entries(products)) {
      const url = URL.parse(product.url);
      if (url && (!product.variantId || product.variantUrl) && !trackedIds.has(pageKey(url.pathname)))
        trackedIds.set(pageKey(url.pathname), id);
    }
    updateTrackLabel();
  }
  chart.onclick = async () => {
    const id = trackedIds.get(pageKey(location.pathname));
    if (!id) return;
    try {
      const result = await chrome.runtime.sendMessage({type: "OPEN_PRODUCT_CHART", id});
      if (!result?.ok) throw new Error();
    } catch {
      alert(tr("Could not open the chart.", "Не удалось открыть график."));
    }
  };
  button.onclick = async () => {
    const product = extract();
    if (!product)
      return alert(
        tr("Could not find a price yet. Reload after the product page finishes loading.", "Цена пока не найдена. Обновите страницу после загрузки товара."),
      );
    button.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({
        type: "TRACK",
        product: { ...product, groupId: baseId(), groupTitle: product.title },
      });
      if (!result?.ok) throw new Error(result?.error || "");
      syncProducts((await chrome.storage.local.get("products")).products);
    } catch (error) {
      alert(tr("Could not add this product.", "Не удалось добавить товар.") + " " + error.message);
    } finally {
      button.disabled = false;
    }
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.language) language = changes.language.newValue;
    if (changes.products) syncProducts(changes.products.newValue);
    else if (changes.language) updateTrackLabel();
  });
  syncProducts((await chrome.storage.local.get("products")).products);
  window.navigation?.addEventListener("currententrychange", updateTrackLabel);
  const panel = document.createElement("div");
  panel.className = "ops-product-actions";
  panel.append(status, chart, untrack, button);
  document.body.append(panel);
})();
