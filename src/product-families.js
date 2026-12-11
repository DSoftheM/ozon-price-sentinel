// Remove only identifiable configuration values. Keep unqualified numbers and
// model suffixes (e.g. "15 Pro" and "15 Pro Max") in the family name.
const configuration = /(?<![\p{L}\d])(?:(?:цвет\s*[:–-]?\s*)?(?:ч[её]рн|бел|сер|красн|зел[её]н|розов|ж[её]лт|фиолетов|голуб|серебрист|золот|прозрачн)(?:ый|ой|ая|ое|ые)|син(?:ий|яя|ее|ие)|black|white|blue|red|green|pink|gr[ae]y|(?:размер|size)\s*[:–-]?\s*(?:\d+(?:[.,]\d+)?|x{0,3}[sl]|m)|\d+(?:[.,]\d+)?(?:\s*[xх×*]\s*\d+(?:[.,]\d+)?){0,2}\s*(?:гб|gb|тб|tb|мл|ml|кг|kg|грамм(?:ов|а)?|г|гр|л|мм|см|шт\.?))(?![\p{L}\d])/giu;

function baseName(title) {
  return (title || "").normalize("NFKC").replace(configuration, " ")
    .replace(/,\s*,+/gu, ",").replace(/(?:[,;]?\s+(?:по|цвет|размер))\s*$/iu, "").replace(/[\s,;:/|–-]+$/u, "").replace(/^[\s,;:/|–-]+/u, "")
    .replace(/\s+/gu, " ").trim();
}

const stopWords = new Set("в и из на для с к со от по под цвет".split(" "));

function profile(name) {
  const tokens = name.toLowerCase().replaceAll("ё", "е").match(/[\p{L}\d]+/gu) || [];
  const words = [...new Set(tokens.filter(word => !stopWords.has(word)))];
  // Model numbers, including hyphenated codes, survive removal of dimensions.
  const model = words.filter(w => /\d/.test(w) || /^(pro|max|ultra|plus|mini|lite)$/.test(w)).sort().join(" ");
  return {words, model};
}

function similar(a, b) {
  if (!a.words.length || !b.words.length) return false;
  const shared = a.words.filter(w => b.words.includes(w));
  const commonBrand = shared.some(w => /^[a-z]{3,}$/.test(w));
  const drillFamily = commonBrand && shared.includes("шуруповерт");
  if (a.model !== b.model && !drillFamily) return false;
  const shortest = Math.min(a.words.length, b.words.length);
  const longest = Math.max(a.words.length, b.words.length);
  if (shortest < 2 || !shared.some(w => w.length >= 3)) return false;
  if (shared.length === longest) return true;
  const sameStart = a.words[0] === b.words[0];
  const prefixPair = sameStart && a.words[1] === b.words[1];
  if (shortest === 2) return prefixPair && shared.length === 2;
  if (sameStart && commonBrand && shared.length >= 4 && shared.length / shortest >= 0.55) return true;
  if (prefixPair && shared.length >= 3 && shared.length / shortest >= 0.75) return true;
  if (prefixPair && shared.length >= 4 && a.words.slice(0,4).join(" ") === b.words.slice(0,4).join(" ")) return true;
  return shared.length >= 3 && shared.length / shortest >= 0.75 &&
    (shared.length / longest >= 0.67 || shared.length === shortest) &&
    (sameStart || commonBrand || shared.length >= 5);
}

function sharedName(names) {
  const shortest = names.reduce((a,b) => a.length <= b.length ? a : b);
  const common = names.map(name => new Set(profile(name).words));
  if (profile(shortest).words.every(t => common.every(set => set.has(t)))) return shortest;
  const parts = shortest.split(/\s+/);
  const splitNames = names.map(name => name.toLowerCase().split(/\s+/));
  const firstDifference = parts.findIndex((word,i) => splitNames.some(words => words[i] !== word.toLowerCase()));
  if (firstDifference >= 4) return parts.slice(0, firstDifference).join(" ").replace(/[,:;-]+$/u, "");
  return parts.filter(word => {
    const tokens = profile(word).words;
    return tokens.length && tokens.every(t => common.every(set => set.has(t)));
  }).join(" ").replace(/[,:;-]+$/u, "") || shortest;
}

export function productFamilies(series, compare) {
  const byId = new Map();
  for (const item of series) {
    const key = String(item.product.groupId || item.product.id);
    if (!byId.has(key)) byId.set(key, []);
    byId.get(key).push(item);
  }
  const inferred = [], families = [];
  const paperTowels = [];
  for (const members of byId.values()) {
    const first = members[0].product;
    if (members.length > 1 || (first.groupId && String(first.groupId) !== String(first.id))) {
      families.push({key:"group-" + (first.groupId || first.id), name:first.groupTitle || first.title, members});
      continue;
    }
    const name = baseName(first.title);
    if (/^(?:бумажные полотенца|полотенца бумажные)(?![\p{L}\d])/iu.test(name)) {
      paperTowels.push(members[0]);
      continue;
    }
    inferred.push({item:members[0], name, signature:profile(name)});
  }
  if (paperTowels.length) families.push({key:"paper-towels", name:"Бумажные полотенца", members:paperTowels});
  // Prefer specific names as anchors. Require a match to every member to avoid
  // a generic listing bridging two unrelated groups.
  inferred.sort((a,b) => b.signature.words.length - a.signature.words.length || compare(a.name,b.name));
  const clusters = [];
  for (const candidate of inferred) {
    const cluster = clusters.find(group => group.every(other => similar(candidate.signature, other.signature)));
    if (cluster) cluster.push(candidate);
    else clusters.push([candidate]);
  }
  for (const group of clusters) {
    const name = sharedName(group.map(c => c.name));
    families.push({key:"inferred-" + name.toLowerCase(), name, members:group.map(c => c.item)});
  }
  const label = item => item.product.variantLabel || item.product.title || "";
  const heading = f => f.members.length === 1 ? label(f.members[0]) : f.name;
  for (const f of families) f.members.sort((a,b) => compare(label(a),label(b)));
  return families.sort((a,b) => compare(heading(a),heading(b)));
}
