const prefix = "priceAlert.";
export const isAlertKey = key => /^priceAlert\.\d{13}\.[\w-]+$/.test(key);
export const alertTime = key => Number(key.split(".")[1]);
export const alertKeys = async () => (await chrome.storage.local.getKeys()).filter(isAlertKey).sort().reverse();

export function archiveAlert(entries, at = Date.now(), id = crypto.randomUUID()) {
  return chrome.storage.local.set({[prefix + at + "." + id]: entries});
}

// The previous version only retained its most recent notification for the session.
export function migrateLastAlert() {
  return navigator.locks.request("migrate-price-alert", async () => {
    const {latestPriceAlert, latestPriceAlertAt} = await chrome.storage.session.get(["latestPriceAlert", "latestPriceAlertAt"]);
    if (!latestPriceAlert?.length || !Number.isFinite(latestPriceAlertAt)) return;
    await archiveAlert(latestPriceAlert, latestPriceAlertAt, "legacy");
    await chrome.storage.session.remove(["latestPriceAlert", "latestPriceAlertAt"]);
  });
}
