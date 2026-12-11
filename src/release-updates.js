export const releases = "https://github.com/DSoftheM/ozon-price-sentinel/releases";
const api = "https://api.github.com/repos/DSoftheM/ozon-price-sentinel/releases/latest";
export const updaterHost = "local.pricesentinel_updates";
const versionPattern = /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){1,3}$/;

export function newer(candidate, current) {
  if (!versionPattern.test(candidate) || !versionPattern.test(current)) return false;
  const parts = candidate.split(".").map(Number), previous = current.split(".").map(Number);
  for (let i = 0; i < 4; i++) {
    const diff = (parts[i] || 0) - (previous[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}

export async function latestRelease() {
  const response = await fetch(api, {credentials:"omit", cache:"no-cache", signal:AbortSignal.timeout(12000)});
  if (!response.ok) throw Error("github");
  const release = await response.json();
  const version = String(release.tag_name).replace(/^v/, "");
  if (release.draft || release.prerelease || !versionPattern.test(version)) throw Error("release");
  const file = "Ozon-Price-Sentinel-" + version + ".zip";
  const has = name => release.assets.some(a => a.name === name && a.state === "uploaded");
  return {version, tag:release.tag_name, zip:has(file), signed:has(file) && has(file+".sig"), checked:Date.now()};
}

export function downloadUrl(release) {
  return release.zip ? releases + "/download/" + encodeURIComponent(release.tag) + "/Ozon-Price-Sentinel-" + encodeURIComponent(release.version) + ".zip" : releases + "/latest";
}
