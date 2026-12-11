import { execFileSync } from 'node:child_process';
import { chromium } from 'patchright';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const scripts = Object.fromEntries(['ozon-reader','wildberries','aliexpress'].map(name =>
  [name, readFileSync(join(import.meta.dirname,'../src',name+'.js'),'utf8')]));
export const sites = ['www.ozon.ru','www.wildberries.ru','aliexpress.ru'];
export function identity(value) {
  const u = URL.parse(value);
  if (!u || u.protocol !== 'https:' || u.port || u.username || u.password) return;
  const host = u.hostname === 'wildberries.ru' ? sites[1] : u.hostname;
  const i = sites.indexOf(host);
  if (i < 0) return;
  const sku = u.pathname.match([/^\/product\/(?:[^/]+-)?(\d+)\/?$/, /^\/catalog\/(\d+)\/detail\.aspx\/?$/, /^\/item\/(\d+(?:_\d+)?)\.html$/][i])?.[1];
  if (!sku) return;
  const option = i ? u.searchParams.get(i===1?'size':'sku_id') : null;
  if (option !== null && !/^\d+$/.test(option)) return;
  u.search=''; u.hash=''; if(option) u.searchParams.set(i===1?'size':'sku_id',option);
  return {i,url:u.href,key:[i,sku,option].join(':')};
}
const minimized = new WeakSet();
async function minimize(page) {
  const session=await page.context().newCDPSession(page);
  try {
    const {windowId,bounds}=await session.send('Browser.getWindowForTarget');
    if(bounds.windowState!=='minimized')
      await session.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'minimized'}});
  } finally {await session.detach().catch(()=>{});}
}
export async function launch(profile,headless,{background=false}={}) {
  const display={noViewport:true};
  if(headless && background){
    const version=execFileSync('/usr/bin/plutil',['-extract','CFBundleShortVersionString','raw','-o','-',
      '/Applications/Google Chrome.app/Contents/Info.plist'],{encoding:'utf8'}).trim();
    const major=version.match(/^([0-9]+)\./)?.[1];
    if(!major)throw Error('Cannot determine Chrome version');
    delete display.noViewport;
    display.viewport={width:1440,height:900};
    display.userAgent=`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
  }
  const ctx=await chromium.launchPersistentContext(profile,{channel:'chrome',headless,...display,
    chromiumSandbox:true,acceptDownloads:false,timeout:25000,
    args:['--disable-background-mode','--no-first-run',...(background && !headless?['--start-minimized']:[])]});
  if(background && !headless){
    minimized.add(ctx);
    try{await minimize(ctx.pages()[0]||await ctx.newPage());}
    catch(error){await ctx.close();throw error;}
  }
  return ctx;
}
export async function check(ctx,item) {
  const target=identity(item.url);
  if (!target) throw Error('url');
  const page=await ctx.newPage();
  const timer=setTimeout(()=>page.close().catch(()=>{}),35000);
  try {
    if(minimized.has(ctx))await minimize(page);
    await page.route('**/*',route=>{
      const r=route.request();
      if(r.isNavigationRequest() && r.frame()===page.mainFrame() && identity(r.url())?.key!==target.key)
        return target.i===0 && new URL(r.url()).origin===new URL(target.url).origin &&
          new URL(r.url()).pathname.startsWith('/search/') ? route.continue() : route.abort();
      return route.continue();
    });
    let status;
    page.on('response',response=>{
      if(response.request().isNavigationRequest() && response.frame()===page.mainFrame())status=response.status();
    });
    await page.goto(target.url,{waitUntil:'domcontentloaded',timeout:20000});
    const adapter=target.i===0?'ozonReader':'marketplaceAdapter';
    const source=scripts[['ozon-reader','wildberries','aliexpress'][target.i]];
    const deadline=Date.now()+16000;
    const needsOption=!target.i && item.variantId && !item.variantUrl;
    let reader, selected=false, previous, mismatch=false;
    while(Date.now()<deadline){
      try{
        reader??=await page.evaluateHandle('(()=>{'+source+'\nreturn '+adapter+'})()');
        const same=identity(page.url())?.key===target.key;
        const soldOut=!target.i && await reader.evaluate(api=>!!api.soldOutCard());
        // A sold-out card can replace the entire variant picker. Never use
        // prices from the replacement SKU or recommendations.
        if(soldOut && (!same || (needsOption && !selected))){
          if(previous==='absent')return {inStock:false,price:null};
          previous='absent';
        }else if(!same){
          mismatch=true;
          previous=null;
        }else if(needsOption && !selected){
          selected=await reader.evaluate((api,v)=>{
            const option=api.variantOptions().find(o=>(v.variantLabel && o.label===v.variantLabel) ||
              (v.variantValue && o.value===v.variantValue));
            if(!option)return false;
            option.button.click();
            return true;
          },item);
          mismatch=!selected;
          if(selected)await page.waitForTimeout(900);
          previous=null;
        }else{
          const p=await reader.evaluate(api=>api.extract());
          mismatch=identity(page.url())?.key!==target.key || !!(target.i && p && p.variantId!==item.id);
          const price=Number.isFinite(p?.price)&&p.price>0?p.price:null;
          const inStock=soldOut || p?.inStock===false?false:null;
          if(!mismatch && (price || inStock===false)){
            const signature=JSON.stringify([price,inStock]);
            if(signature===previous)return {price,inStock};
            previous=signature;
          }else previous=null;
        }
      }catch(error){
        if(page.isClosed() || !/execution context was destroyed|different document|cannot find context|context.*disposed|JSHandle.*context/i.test(error.message))throw error;
        reader=null;selected=false;previous=null;
      }
      await page.waitForTimeout(previous?400:250);
    }
    if([403,429,498].includes(status))throw Error('denied');
    throw Error(mismatch?'variant':'price');
  } finally {clearTimeout(timer);await page.close().catch(()=>{});}
}
