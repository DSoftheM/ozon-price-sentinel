import { capture, materialize, merge, isViewKey, stateKeys } from "./sync-model.js";

const local = chrome.storage.local;
const api = "https://www.googleapis.com";
const scope = "https://www.googleapis.com/auth/drive.appdata";
const prefix = "ozon-sentinel-v1-";
const poll = "sentinel-drive-poll", push = "sentinel-drive-push";
const equals = (a,b) => JSON.stringify(a) === JSON.stringify(b);

async function authorize(client, interactive, email) {
  const cached = (await chrome.storage.session.get("driveToken")).driveToken;
  if (!interactive && cached?.client === client && cached.until > Date.now()) return cached.token;
  const redirect = chrome.identity.getRedirectURL("drive");
  const nonce = crypto.randomUUID();
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:"token",scope,state:nonce,
    prompt:interactive ? "select_account" : "none"});
  if (!interactive && email) url.searchParams.set("login_hint", email);
  const result = new URL(await chrome.identity.launchWebAuthFlow({url:url.href,interactive,
    ...(!interactive && {abortOnLoadForNonInteractive:false,timeoutMsForNonInteractive:15000})}));
  const fragment = new URLSearchParams(result.hash.slice(1));
  if (result.origin + result.pathname !== redirect || fragment.get("state") !== nonce ||
      !fragment.get("access_token")) throw Error(fragment.get("error") || "Google authorization failed");
  const token = fragment.get("access_token");
  await chrome.storage.session.set({driveToken:{client,token,until:Date.now() + (Number(fragment.get("expires_in"))-90)*1000}});
  return token;
}
function drive(token, config) {
  return async (path, options = {}) => {
    const send = () => fetch(api+path,{...options,signal:AbortSignal.timeout(25000),
      headers:{Authorization:"Bearer "+token,...options.headers}});
    let res = await send();
    if(res.status===401 && config){
      await chrome.storage.session.remove("driveToken");
      token=await authorize(config.client,false,config.email);
      // Verify the account before replaying any request, including writes.
      const user=await account(drive(token));
      if(user.permissionId!==config.account){
        await chrome.storage.session.remove("driveToken");
        throw Error("Select the previously connected Google account");
      }
      res=await send();
    }
    if (!res.ok) {
      if (res.status===401) await chrome.storage.session.remove("driveToken");
      const details = await res.json().catch(() => null);
      throw Error(details?.error?.message || "Google Drive HTTP "+res.status);
    }
    return res;
  };
}
async function versions(request) {
  const files = [];
  let pageToken;
  do {
    const q = new URLSearchParams({spaces:"appDataFolder",q:"trashed = false and name contains '"+prefix+"'",
      fields:"nextPageToken,files(id,name,createdTime)",pageSize:"100"});
    if (pageToken) q.set("pageToken",pageToken);
    const result = await (await request("/drive/v3/files?"+q)).json();
    files.push(...result.files.filter(f=>/^ozon-sentinel-v1-[a-f0-9-]{36}\.gz$/.test(f.name)));
    pageToken=result.nextPageToken;
  } while (pageToken);
  return files.sort((a,b)=>b.createdTime.localeCompare(a.createdTime) || b.id.localeCompare(a.id));
}
async function readVersion(request,id) {
  const response = await request("/drive/v3/files/"+encodeURIComponent(id)+"?alt=media");
  const data = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json();
  if (data.version !== 1 || !data.rows) throw Error("Unsupported cloud backup");
  return data.rows;
}
async function upload(request,name,rows) {
  const gzip = await new Response(new Blob([JSON.stringify({version:1,rows})]).stream()
    .pipeThrough(new CompressionStream("gzip"))).blob();
  const boundary = crypto.randomUUID();
  const body = new Blob(["--"+boundary+"\r\nContent-Type: application/json\r\n\r\n",
    JSON.stringify({name,parents:["appDataFolder"],mimeType:"application/gzip"}),
    "\r\n--"+boundary+"\r\nContent-Type: application/gzip\r\n\r\n",gzip,"\r\n--"+boundary+"--\r\n"]);
  await request("/upload/drive/v3/files?uploadType=multipart",{method:"POST",body,headers:{"Content-Type":"multipart/related; boundary="+boundary}});
}
async function account(request) {
  const info=await (await request("/drive/v3/about?fields=user(permissionId,emailAddress)")).json();
  if (!info.user?.permissionId) throw Error("Unknown Google account");
  return info.user;
}
async function synchronize(config,request) {
  const user = await account(request);
  if (user.permissionId !== config.account) throw Error("Select the previously connected Google account");
  const files = await versions(request);
  const newest = new Map();
  for(const file of files) if (!newest.has(file.name)) newest.set(file.name,file);
  const {driveReplica: previous} = await local.get("driveReplica");
  const incoming = {};
  for(const file of newest.values()) {
    if (!previous?.seen?.includes(file.id)) merge(incoming,await readVersion(request,file.id));
  }
  const snapshot = await navigator.locks.request("sentinel-state",()=>navigator.locks.request("price-history-update",async()=>{
    const data = await local.get(null);
    const replica = data.driveReplica || {rows:{},device:crypto.randomUUID()};
    const {next,changed} = capture(replica.rows,data,replica.device,Date.now(),!data.driveReplica && files.length > 0);
    merge(next,incoming);
    const restored = materialize(next);
    const patch = {};
    for(const key of [...stateKeys,...new Set([...Object.keys(data),...Object.keys(restored)].filter(isViewKey))]) {
      const value = restored[key] ?? null;
      if (!equals(data[key] ?? null,value)) patch[key]=value;
    }
    const entry = {device:replica.device,rows:next,seen:[...newest.values()].map(f=>f.id),
      pending:!!replica.pending || changed};
    await local.set({...patch,driveReplica:entry});
    return entry;
  }));
  if(snapshot.pending) {
    const ownName=prefix+snapshot.device+".gz";
    await upload(request,ownName,snapshot.rows);
    await local.set({driveReplica:{...snapshot,pending:false}});
    for(const old of files.filter(f=>f.name===ownName).slice(4)) {
      await request("/drive/v3/files/"+encodeURIComponent(old.id),{method:"DELETE"});
    }
  }
  await local.set({driveLastSuccess:Date.now(),driveError:""});
}
async function run(action, payload={}) {
  return navigator.locks.request("sentinel-drive",async()=>{
    let {driveConfig:config}=await local.get("driveConfig");
    if(action==="disconnect") {
      await local.remove(["driveConfig","driveError","driveLastSuccess"]);
      await chrome.storage.session.remove("driveToken");
      await chrome.alarms.clear(poll);
      await chrome.alarms.clear(push);
      return;
    }
    if(action!=="connect" && !config) return;
    try {
      const client=action==="connect" ? payload.client.trim() : config.client;
      if(!/^[\w-]+\.apps\.googleusercontent\.com$/.test(client)) throw Error("Invalid OAuth Client ID");
      const request=drive(await authorize(client,action==="connect",config?.email),action==="connect"?null:config);
      if(action==="connect") {
        const user=await account(request);
        const {driveOwner}=await local.get("driveOwner");
        if(driveOwner && driveOwner!==user.permissionId+"|"+client) throw Error("Select the original Google account and client ID");
        config={client,account:user.permissionId,email:user.emailAddress};
        await local.set({driveConfig:config,driveOwner:user.permissionId+"|"+client});
        await chrome.alarms.create(poll,{periodInMinutes:5});
      }
      if(action==="versions" || action==="download") {
        if ((await account(request)).permissionId!==config.account) throw Error("Google account mismatch");
        const all=await versions(request);
        if(action==="versions") return all;
        if(!all.some(f=>f.id===payload.id)) throw Error("Unknown backup");
        const rows={};
        merge(rows,await readVersion(request,payload.id));
        return {version:1,...materialize(rows)};
      }
      await synchronize(config,request);
    } catch(error) {
      if(action==="connect" || /account mismatch|Select the .*account/.test(error.message)) await chrome.storage.session.remove("driveToken");
      await local.set({driveError:error.message});
      throw error;
    }
  });
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(message.type!=="DRIVE_SYNC" || sender.url!==chrome.runtime.getURL("options.html")) return;
  run(message.action,message).then(value=>reply({ok:true,value}),e=>reply({ok:false,error:e.message}));
  return true;
});
chrome.alarms.onAlarm.addListener(a=>{
  if([poll,push].includes(a.name)) run("sync").catch(()=>{});
});
// Reloading an unpacked extension clears session storage. Restore the
// schedule even when Chrome doesn't emit onStartup or onInstalled.
async function restoreDrive(){
  await navigator.locks.request("sentinel-drive-restore", async()=>{
    const {driveConfig}=await local.get("driveConfig");
    if(!driveConfig)return;
    const alarm=await chrome.alarms.get(poll);
    const {driveRestored}=await chrome.storage.session.get("driveRestored");
    if(!alarm || alarm.periodInMinutes!==5)
      await chrome.alarms.create(poll,{periodInMinutes:5});
    if(driveRestored && alarm)return;
    await chrome.storage.session.set({driveRestored:true});
    await run("sync").catch(()=>{});
  });
}
chrome.runtime.onStartup.addListener(restoreDrive);
chrome.runtime.onInstalled.addListener(restoreDrive);
void restoreDrive();
chrome.storage.onChanged.addListener(async(changes,area)=>{
  if(area!=="local" || changes.driveReplica || !Object.keys(changes).some(k=>stateKeys.includes(k)||isViewKey(k))) return;
  if((await local.get("driveConfig")).driveConfig && !await chrome.alarms.get(push))
    await chrome.alarms.create(push,{delayInMinutes:0.5});
});
