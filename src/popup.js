import "./instant-tip.js";
import { shortName, getState, rubles, applyTheme } from "./store.js";
const escapeName = value => String(value ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const list = document.querySelector("#list");
function chart(history) { if (history.length < 2) return '<div class="chart empty">Price chart appears after a change</div>'; const p=history.map(x=>x.price), min=Math.min(...p), max=Math.max(...p), pts=p.map((v,i)=>`${i/(p.length-1)*260},${52-(v-min)/(max-min||1)*42}`).join(" "); return `<svg class="chart" viewBox="0 0 260 60" preserveAspectRatio="none"><polyline points="${pts}"/></svg>`; }
async function render() { const { products, settings } = await getState(); applyTheme(settings.theme); const items = Object.values(products).sort((a,b)=>(a.closeToMin?0:1)-(b.closeToMin?0:1)); list.innerHTML = items.length ? items.map(x => `<article data-id="${x.id}"><img src="${x.image||''}"><div class="info"><strong data-tip="${escapeName(x.title)}">${escapeName(shortName(x.title, settings.nameLimit))}</strong><div><span class="price">${rubles(x.price)}</span><span class="min">min ${rubles(x.min || x.price)}</span></div>${chart(x.history||[])}<label>Target <input type="number" value="${x.target}" data-target="${x.id}"> ₽</label>${x.closeToMin ? `<em>Near record low (±${settings.nearMinPercent}%)</em>` : ''}</div><button class="remove" data-remove="${x.id}">×</button></article>`).join("") : '<section class="blank">Open an Ozon product page and click <b>Track price</b>. Your tracked products will appear here.</section>';
}
document.addEventListener("change", async e => { if(e.target.dataset.target) { const { products }=await getState(); products[e.target.dataset.target].target=Number(e.target.value); await chrome.storage.local.set({products}); }});
document.addEventListener("click", async e => { const id=e.target.dataset.remove; if(id && confirm((await chrome.storage.local.get("language")).language === "en" ? "Stop tracking this product? You can restore it in Settings." : "Перестать отслеживать этот товар? Его можно восстановить в настройках.")){await chrome.runtime.sendMessage({type:"UNTRACK",id});render();} });
document.querySelector("#settings").onclick=()=>chrome.runtime.openOptionsPage();
document.querySelector("#dashboard").onclick=()=>chrome.tabs.create({url: chrome.runtime.getURL("dashboard.html")});
document.querySelector("#refresh").onclick=async()=>{await chrome.runtime.sendMessage({type:"REFRESH"});setTimeout(render,600)};
chrome.runtime.onMessage.addListener(m=>{if(m.type==='ALERT'&&m.sound)document.querySelector('#sound').play().catch(()=>{});render()}); render();
