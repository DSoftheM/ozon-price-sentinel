// Chrome keeps the last badge while the service worker sleeps.
const keys = ["headlessEnabled","helperProgress","helperOffline","missingProfileLogins","driveConfig","driveError","language"];
const expiryAlarm = "action-status-expiry";
let animation, generation = 0;
async function refreshBadge() {
  const revision = ++generation;
  const [state, {tabProgress}] = await Promise.all([chrome.storage.local.get(keys),chrome.storage.session.get("tabProgress")]);
  if (revision !== generation) return;
  clearInterval(animation);
  const runs = [tabProgress, state.headlessEnabled && !state.helperOffline && state.helperProgress].filter(r=>r?.total);
  const active = runs.find(r=>!r.finished);
  const latest = runs.sort((a,b)=>b.finished-a.finished)[0];
  const ru = state.language !== "en";
  const warnings = [];
  if (state.driveConfig && state.driveError) warnings.push("Google Drive");
  if (state.headlessEnabled && state.missingProfileLogins?.length) warnings.push(...state.missingProfileLogins);
  if (state.headlessEnabled && state.helperOffline) warnings.push(ru?"Помощник недоступен":"Helper unavailable");
  const recent = latest?.finished + 60000 > Date.now() && !latest.cancelled;
  let text="", color="#3976ca", title="Ozon Price Sentinel";
  if (active) {
    title += " · " + (active.paused ? (ru?"Пауза":"Paused") : (ru?"Проверка цен":"Checking prices")) + " " + active.done + "/" + active.total;
    text=active.paused?"Ⅱ":"◐";
    if (!active.paused) {
      const frames=["◐","◓","◑","◒"]; let frame=0;
      animation=setInterval(()=>chrome.action.setBadgeText({text:frames[++frame%4]}),650);
    }
  } else if (warnings.length || (recent && latest.failed)) {
    text="!";color="#bd6900";
  } else if (recent) {
    text="✓";color="#17814e";
  }
  if (warnings.length) title+=" · "+warnings.join(", ");
  if (!active && recent) {
    title+=" · "+(latest.failed ? (ru?"Ошибок: ":"Errors: ")+latest.failed : (ru?"Проверка завершена":"Check complete"));
    await chrome.alarms.create(expiryAlarm,{when:latest.finished+60000});
  }
  if(revision!==generation)return;
  await Promise.all([chrome.action.setBadgeText({text}),chrome.action.setBadgeBackgroundColor({color}),chrome.action.setTitle({title})]);
}
chrome.storage.onChanged.addListener((changes,area)=>{
  if ((area==="local" && keys.some(key=>key in changes)) || (area==="session" && changes.tabProgress)) void refreshBadge();
});
chrome.alarms.onAlarm.addListener(({name})=>{if(name===expiryAlarm)void refreshBadge();});
void refreshBadge();
