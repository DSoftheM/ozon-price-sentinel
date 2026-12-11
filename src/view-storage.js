import { isViewKey } from "./sync-model.js";

// Migrate the old dashboard preferences once, including when Settings is opened first.
export const viewReady = navigator.locks.request("sentinel-state", async () => {
  const keys = (await chrome.storage.local.getKeys()).filter(isViewKey);
  const saved = await chrome.storage.local.get(keys);
  const migrate = {};
  for (const key of Object.keys(localStorage).filter(isViewKey)) {
    if (!(key in saved)) migrate[key] = localStorage.getItem(key);
  }
  if (Object.keys(migrate).length) await chrome.storage.local.set(migrate);
  for (const [key,value] of Object.entries(saved).filter(([key]) => isViewKey(key))) mirror(key,value);
});
function mirror(key,value) {
  if (value == null) localStorage.removeItem(key);
  else localStorage.setItem(key,value);
}
function write(key,value) {
  mirror(key,value);
  return navigator.locks.request("sentinel-state",()=>chrome.storage.local.set({[key]:value}));
}
export const viewStorage = {getItem:key=>localStorage.getItem(key), setItem:write, removeItem:key=>write(key,null)};
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=="local") return;
  for(const [key,change] of Object.entries(changes)) if(isViewKey(key)) mirror(key,change.newValue);
});
