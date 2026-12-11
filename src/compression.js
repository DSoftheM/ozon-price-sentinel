export function compactProducts(products) {
  const result = { ...products };
  let before = 0, after = 0, affected = 0;
  for (const [id, product] of Object.entries(products)) {
    if (!Array.isArray(product.history)) continue;
    const history = product.history;
    const same = (a, b) => a.price === b.price && !!a.carriedPrice === !!b.carriedPrice && (a.inStock !== false) === (b.inStock !== false);
    const kept = history.filter((point, i) => i === 0 || i === history.length - 1 ||
      !same(history[i - 1], point) || !same(point, history[i + 1]));
    before += history.length;
    after += kept.length;
    if (kept.length < history.length) {
      result[id] = { ...product, history: kept };
      affected++;
    }
  }
  return { products: result, before, after, affected };
}

export async function productDigest(products) {
  const bytes = new TextEncoder().encode(JSON.stringify(products));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
