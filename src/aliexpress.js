(async () => {
  const panel = document.createElement("div");
  panel.className = "ops-product-actions";
  const track = document.createElement("button");
  const status = document.createElement("span");
  const chart = document.createElement("button");
  track.className = "ops-track";
  status.className = "ops-track ops-tracked";
  chart.className = "ops-chart";
  panel.append(track, status, chart);
  const state = await chrome.storage.local.get(["products", "language"]);
  let ids = new Set(Object.keys(state.products || {}));
  let english = state.language === "en";
  const tr = (en, ru) => english ? en : ru;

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
  function render() {
    const key = identity();
    if (!key) { panel.remove(); return; }
    const tracked = ids.has(key.variantId);
    track.hidden = tracked;
    status.hidden = chart.hidden = !tracked;
    track.textContent = tr("Track this product","Отслеживать этот товар");
    chart.textContent = tr("Open chart","Открыть график");
    status.textContent = tr("✓ Tracking this product","✓ Товар отслеживается");
    if (!panel.isConnected) document.body.append(panel);
  }
  track.onclick = async () => {
    const product = extract();
    if (!product) return alert(tr("The current price in RUB is unavailable.", "Не удалось прочитать текущую цену в рублях."));
    track.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({type:"TRACK",product});
      if (!result?.ok) throw Error();
    } catch { alert(tr("Could not track this product.","Не удалось добавить товар.")); }
    finally { track.disabled = false; }
  };
  chart.onclick = () => chrome.runtime.sendMessage({type:"OPEN_PRODUCT_CHART",id:identity()?.variantId});
  let generation = 0;
  async function check(manualCheck = false, expectedId = identity()?.variantId) {
    const current = ++generation;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (current !== generation || expectedId !== identity()?.variantId) return;
      const product = extract();
      if (product) {
        await chrome.runtime.sendMessage({type:"PRODUCT_SEEN",product,manualCheck});
        return;
      }
      await new Promise(resolve => setTimeout(resolve,300));
    }
    if (current === generation) await chrome.runtime.sendMessage({type:"CHECK_WITHOUT_PRICE"});
  }
  chrome.runtime.onMessage.addListener(msg => {
    if (msg.type === "EXTRACT_VARIANT" || msg.type === "EXTRACT") void check(msg.manualCheck,msg.product?.id);
  });
  chrome.storage.onChanged.addListener((changes,area) => {
    if (area !== "local" || !(changes.products || changes.language)) return;
    if (changes.products) ids = new Set(Object.keys(changes.products.newValue || {}));
    if (changes.language) english = changes.language.newValue === "en";
    render();
  });
  let currentId = identity()?.variantId;
  window.navigation?.addEventListener("currententrychange", () => {
    const next = identity()?.variantId;
    if (next === currentId) return;
    currentId = next;
    generation++;
    render();
    setTimeout(() => { if (next && next === currentId) void check(false,next); },500);
  });
  render();
  if (currentId) void check();
})();
