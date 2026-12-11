(async () => {
  const { identity, extract } = marketplaceAdapter;
  const panel = document.createElement("div");
  panel.className = "ops-product-actions";
  const track = document.createElement("button");
  const status = document.createElement("span");
  const chart = document.createElement("button");
  track.className = "ops-track";
  status.className = "ops-track ops-tracked";
  chart.className = "ops-chart";

  const state = await chrome.storage.local.get(["products", "language"]);
  let ids = new Set(Object.keys(state.products || {}));
  let english = state.language === "en";
  const tr = (en, ru) => english ? en : ru;

  const untrack = createUntrackButton(() => identity()?.variantId, tr);
  panel.append(track, status, chart, untrack);
  function render() {
    const key = identity();
    if (!key) { panel.remove(); return; }
    const tracked = ids.has(key.variantId);
    track.hidden = tracked;
    status.hidden = chart.hidden = untrack.hidden = !tracked;
    labelProductActions(track, status, chart, untrack, tr);
    if (!panel.isConnected) document.body.append(panel);
  }
  track.onclick = async () => {
    const expectedId = identity()?.variantId;
    track.disabled = true;
    try {
      let product;
      for (let attempt = 0; attempt < 12; attempt++) {
        if (identity()?.variantId !== expectedId) return;
        product = await extract();
        if (product) break;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      if (!product) return alert(tr("The current price in RUB is unavailable.", "Не удалось прочитать текущую цену в рублях."));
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
      const product = await extract();
      if (current !== generation || expectedId !== identity()?.variantId) return;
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
    setTimeout(() => { if (ids.has(next) && next === currentId) void check(false,next); },500);
  });
  render();
  if (ids.has(currentId)) void check();
})();
