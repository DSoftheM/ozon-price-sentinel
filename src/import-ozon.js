export function mergeOzonExport(rows, products) {
  let observations = 0;
  const entries = Object.entries(rows);
  if (!entries.length) throw new Error("The export is empty");
  for (const [id, row] of entries) {
    const url = new URL(row.url);
    if (url.origin !== "https://www.ozon.ru" || !/^\d+$/.test(id) ||
        !url.pathname.startsWith("/product/") || !url.pathname.replace(/\/$/, "").endsWith(id) ||
        !Array.isArray(row.priceHistory)) throw new Error("Invalid Ozon product: " + id);
    const existing = products[id];
    const points = new Map();
    for (const entry of row.priceHistory) {
      const at = Date.parse(entry.date);
      const price = [entry.greenPrice, entry.regularPrice].find(n => Number.isFinite(n) && n > 0);
      if (Number.isFinite(at) && price) {
        points.set(at, { at, price });
        observations++;
      }
    }
    for (const point of existing?.history || []) points.set(point.at, point);
    const history = [...points.values()].sort((a, b) => a.at - b.at);
    const latest = history.at(-1);
    products[id] = {
      title: row.name, image: row.image, url: url.href, ...existing, id, history,
      price: latest?.price ?? existing?.price ?? null,
      lastChecked: latest?.at ?? existing?.lastChecked ?? null,
      createdAt: Math.min(existing?.createdAt ?? Date.now(), history[0]?.at ?? Date.now()),
      min: history.length ? history.reduce((min, p) => Math.min(min, p.price), Infinity) : null,
      target: existing?.target ?? row.settings?.targetPrice ?? null,
    };
  }
  return { count: entries.length, observations };
}
