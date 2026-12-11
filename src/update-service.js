import {latestRelease, newer, updaterHost} from "./release-updates.js";

const local = chrome.storage.local;
const checkAlarm = "github-release-check", retryAlarm = "github-release-install";

async function applyRelease(release) {
  return navigator.locks.request("sentinel-state", async () => {
    const {autoInstallUpdates, headlessEnabled} = await local.get(["autoInstallUpdates","headlessEnabled"]);
    if (!autoInstallUpdates || !release?.signed || !newer(release.version, chrome.runtime.getManifest().version)) return;
    const {tabRun} = await chrome.storage.session.get("tabRun");
    const profile = headlessEnabled && await chrome.runtime.sendNativeMessage("local.pricesentinel",{cmd:"status"});
    if (tabRun || (profile && (!profile.ok || profile.pending || profile.login || profile.checkingAuth))) {
      await local.set({installState:"waiting"});
      await chrome.alarms.create(retryAlarm,{delayInMinutes:2});
      return;
    }
    const result = await chrome.runtime.sendNativeMessage(updaterHost,{cmd:"install",tag:release.tag});
    if (!result?.ok || result.version !== release.version) throw Error("install");
    await local.remove("installState");
    chrome.runtime.reload();
  });
}

async function update(check) {
  return navigator.locks.request("github-updates", async () => {
    let {releaseInfo} = await local.get("releaseInfo");
    if (check) {
      try { releaseInfo=await latestRelease(); }
      catch { await local.set({releaseCheckFailed:true}); return {ok:false}; }
      await local.set({releaseInfo,releaseCheckFailed:false});
    }
    try { await applyRelease(releaseInfo); }
    catch { await local.set({installState:"failed"}); }
    return {ok:true};
  });
}
async function schedule() {
  if (!await chrome.alarms.get(checkAlarm))
    await chrome.alarms.create(checkAlarm,{delayInMinutes:1,periodInMinutes:360});
}
void schedule();
chrome.alarms.onAlarm.addListener(({name})=>{
  if (name===checkAlarm || name===retryAlarm) void update(name===checkAlarm);
});
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if (message.type!=="CHECK_RELEASE" || sender.url!==chrome.runtime.getURL("options.html")) return;
  update(true).then(respond,()=>respond({ok:false}));
  return true;
});
