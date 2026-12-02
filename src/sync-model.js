// Each independently editable value has a clock. An entry without a value is a
// deletion and travels with future backups so an offline computer can catch up.
export const stateKeys = ["products", "trash", "settings", "language", "dashboardPrefs", "recentProductIds"];
export const isViewKey = key => /^sentinel\.(dashboard(Range|Zoom|Search)|readyOnly|unpurchasedOnly|pauseDays|panelHeight\.[\w-]+)$/.test(key);
const safe = key => typeof key === "string" && !["__proto__", "constructor", "prototype"].includes(key);
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
function flatten(state) {
  const rows = {};
  const add = (path, value) => { rows[JSON.stringify(path)] = value; };
  for (const key of ["settings", "dashboardPrefs"]) {
    for (const [name,value] of Object.entries(state[key] || {})) add([key,name],value);
  }
  for (const key of ["language","recentProductIds", ...Object.keys(state).filter(isViewKey)]) {
    if (state[key] !== undefined && state[key] !== null) add([key],state[key]);
  }
  function product(id, item, location) {
    add(["location",id],location);
    for (const [name,value] of Object.entries(item)) {
      if (name !== "history") add(["field",id,name],value);
    }
    for (const point of item.history || []) add(["point",id,String(point.at),String(point.price)],point);
  }
  for (const [id,entry] of Object.entries(state.trash || {})) product(id,entry.product,entry.expiresAt);
  for (const [id,item] of Object.entries(state.products || {})) product(id,item,"active");
  return rows;
}
export function capture(base, state, device, now, initial) {
  const next = {...base};
  const values = flatten(state);
  let changed = false;
  for (const key of new Set([...Object.keys(base), ...Object.keys(values)])) {
    if (equal(base[key]?.[2], values[key])) continue;
    const stamp = initial ? 0 : Math.max(now, (base[key]?.[0] ?? 0) + 1);
    next[key] = Object.hasOwn(values,key) ? [stamp, device, values[key]] : [stamp, device];
    changed = true;
  }
  return {next, changed};
}
export function merge(into, rows) {
  if (!rows || typeof rows !== "object" || Array.isArray(rows)) throw Error("Invalid cloud snapshot");
  for (const [key, cell] of Object.entries(rows)) {
    const path = JSON.parse(key);
    if (!Array.isArray(path) || !path.every(safe) || !Array.isArray(cell) ||
        ![2,3].includes(cell.length) || !Number.isSafeInteger(cell[0]) || typeof cell[1] !== "string") throw Error("Invalid cloud record");
    const old = into[key];
    if (!old || cell[0] > old[0] || (cell[0] === old[0] && cell[1] > old[1])) into[key] = cell;
  }
}
export function materialize(rows) {
  const state = {products:{},trash:{},settings:{},dashboardPrefs:{},recentProductIds:[]};
  const items = new Map(), locations = new Map();
  for (const [key,cell] of Object.entries(rows)) {
    if (cell.length < 3) continue;
    const [kind,id,name] = JSON.parse(key), value = cell[2];
    if ([kind,id,name].some(part => part !== undefined && !safe(part))) throw Error("Invalid field");
    if (kind === "settings" || kind === "dashboardPrefs") state[kind][id] = value;
    else if (kind === "language" || kind === "recentProductIds" || isViewKey(kind)) state[kind] = value;
    else if (kind === "location") locations.set(id,value);
    else if (kind === "field" || kind === "point") {
      if (!items.has(id)) items.set(id,{history:[]});
      const item = items.get(id);
      if (kind === "field" && name !== "history") item[name] = value;
      if (kind === "point") item.history.push(value);
    }
  }
  for (const [id, location] of locations) {
    const item = items.get(id);
    if (!item) continue;
    item.history.sort((a,b) => a.at-b.at || a.price-b.price);
    if (item.history.length) {
      const last = item.history.at(-1);
      item.price = last.price;
      item.lastChecked = last.at;
      item.inStock = last.inStock !== false;
      item.min = item.history.reduce((low,p) => Math.min(low,p.price), Infinity);
      item.closeToMin = item.price <= item.min * (1 + (state.settings.nearMinPercent ?? 5)/100);
    }
    if (location === "active") state.products[id] = item;
    else state.trash[id] = {product:item, expiresAt:location};
  }
  return state;
}
