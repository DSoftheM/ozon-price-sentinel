import {accountStatus} from './auth.mjs';
import net from 'node:net';
import fs from 'node:fs';
import {join} from 'node:path';
import {launch,check,sites,identity} from './browser.mjs';
process.umask(0o077);
process.chdir(join(import.meta.dirname,'..'));
const file='jobs.json';
const state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{items:[],queue:[],results:[],auth:{},enabled:false};
function save(){
  fs.writeFileSync(file+'.tmp',JSON.stringify(state));fs.renameSync(file+'.tmp',file);
}
let busy=false,login=false,context,active=new Set();
function enqueue(items,manual,full=false) {
  if(!state.queue.length && items.length){
    state.progress={started:Date.now(),total:0,done:0,failed:0,errors:[]};
  }
  for(const item of items){
    const prior=state.queue.find(x=>x.id===item.id);
    if(prior) { prior.manual ||= manual; prior.full ||= full; }
    else {
      state.queue.push({id:item.id,manual,full});
      if(state.progress)state.progress.total++;
    }
  }
  save();
}
async function tick(){
  if(busy||login||checkingAuth||!state.enabled || (state.progress?.paused && state.queue.length))return;
  if(state.auto && !state.queue.length && state.next<=Date.now()){
    state.last=Date.now();state.next=state.last+state.interval;
    state.retryErrors={};delete state.retryAt;state.failed=0;state.success=0;enqueue(state.items,false,true);
  } else if(state.auto && !state.queue.length && state.retryAt && Date.now()>=state.retryAt){
    const items=state.items.filter(item=>Object.hasOwn(state.retryErrors||{},item.id));
    state.retryErrors={}; delete state.retryAt;
    enqueue(items,false);
  }
  if(!state.queue.length)return;
  busy=true;
  try {
    context=await launch(join(process.cwd(),'profile'),state.headless!==false,{background:true});
    state.error=null;
    async function worker(){
      while(state.enabled && !login && !state.progress?.paused){
        const job=state.queue.find(j=>!active.has(j.id));
        if(!job)return;
        active.add(job.id);
        const item=state.items.find(p=>p.id===job.id);
        let failed=false;
        try{
          const data=await check(context,item);
          if(state.enabled && state.queue.includes(job)){
            state.results.push({...data,id:item.id,at:Date.now(),manual:job.manual,url:item.url});
            if(data.inStock===false && state.progress)
              (state.progress.unavailable??=[]).push({id:item.id,at:Date.now(),reason:"soldOut"});
            state.success=(state.success||0)+1;
          }
        }catch(error){
          if(!login && state.queue.includes(job)){
            const message=String(error?.message||"");
            failed=["price","variant","url","denied"].includes(message)?message:
              /timeout|closed/i.test(message)?"timeout":/net::/i.test(message)?"network":"unknown";
            state.failed=(state.failed||0)+1;state.lastFailure=identity(item.url)?.i;}
        }finally{
          active.delete(job.id);
          if(!login && state.queue.includes(job)){
            state.queue=state.queue.filter(j=>j!==job);
            if(failed && job.full && state.auto) (state.retryErrors??={})[job.id]=true;
            if(!failed && state.retryErrors) delete state.retryErrors[job.id];
            if(!state.queue.length && Object.keys(state.retryErrors||{}).length && !state.retryAt)
              state.retryAt=(Date.now()+state.next)/2;
            if(state.progress){
              state.progress.done++;
              if(failed){
                state.progress.failed++;
                (state.progress.errors??=[]).push({id:job.id,at:Date.now(),reason:failed});
              }
              if(!state.queue.length)state.progress.finished=Date.now();
            }
          }
          save();
        }
      }
    }
    await Promise.all([inspectStores(context), ...Array.from({length:state.limit},worker)]);
  }catch{state.error='launch';save();}
  finally{await context?.close().catch(()=>{});context=null;busy=false;}
}
let loginContext,checkingAuth=false;
async function observeAccount(page,i){
  const host=URL.parse(page.url())?.hostname;
  if(host!==sites[i] && host!==sites[i].replace(/^www\./,''))return;
  const status=await page.evaluate(accountStatus,i).catch(()=>null);
  if(status)state.auth[i]={status,at:Date.now()};
  return status;
}
async function inspectStores(ctx){
  const started=Date.now();
  await Promise.allSettled(sites.map(async(host,i)=>{
    const page=await ctx.newPage();
    try{
      await page.goto('https://'+host+'/',{waitUntil:'domcontentloaded',timeout:15000});
      for(let n=0;n<12;n++){
        await page.waitForTimeout(850);
        if(await observeAccount(page,i)==='in')break;
      }
    }finally{await page.close().catch(()=>{});}
  }));
  for(let i=0;i<sites.length;i++){
    state.auth[i]={...state.auth[i],checkedAt:Date.now(),missed:!(state.auth[i]?.at>=started)};
  }
  save();
}
async function refreshAuth(){
  checkingAuth=true;
  let ctx;
  try{
    ctx=await launch(join(process.cwd(),'profile'),state.headless!==false,{background:true});
    await inspectStores(ctx);
  }finally{
    await ctx?.close().catch(()=>{});
    checkingAuth=false;void tick();
  }
}
async function profile(){
  login=true;
  try{
    await context?.close();
    while(busy)await new Promise(r=>setTimeout(r,200));
    const ctx=await launch(join(process.cwd(),'profile'),false);
    state.error=null;
    const closed=new Promise(resolve=>ctx.once('close',resolve));
    loginContext=ctx;
    // On macOS the browser process can outlive its last window.
    const watch=page=>page.once('close',()=>{
      setTimeout(()=>{
        if(loginContext===ctx && !ctx.pages().length)void ctx.close().catch(()=>{});
      },500);
    });
    ctx.on('page',watch);
    ctx.pages().forEach(watch);
    const pages=[ctx.pages()[0]||await ctx.newPage(),await ctx.newPage(),await ctx.newPage()];
    pages.forEach((page,i)=>page.goto('https://'+sites[i]+'/').catch(()=>{}));
    const inspect=async()=>{
      for(const page of ctx.pages()){
        const i=sites.findIndex(host=>host.replace(/^www\./,'')===URL.parse(page.url())?.hostname.replace(/^www\./,''));
        if(i<0)continue;
        await observeAccount(page,i);
      }
    };
    const timer=setInterval(inspect,2500);
    await closed;clearInterval(timer);
  }catch{state.error='launch';}
  finally{loginContext=null;login=false;save();void tick();}
}
function handle(m){
  if(m.cmd==='mode' && typeof m.headless==='boolean'){
    state.headless=m.headless;
    save();
  }
  if(m.cmd==='auth' && state.enabled && !busy && !login && !checkingAuth)void refreshAuth().catch(()=>{});
  if(m.cmd==='login' && !login && !checkingAuth)void profile();
  if(m.cmd==='finishLogin')void loginContext?.close().catch(()=>{});
  if(m.cmd==='config'){
    const old=JSON.stringify(state);
    state.enabled=!!m.enabled;
    state.auto=state.enabled && !!m.auto;
    if(!state.auto || state.interval!==m.interval){delete state.retryAt;delete state.retryErrors;}
    state.items=state.enabled?m.items.filter(p=>identity(p.url)):[];
    state.queue=state.queue.filter(j=>state.items.some(p=>p.id===j.id) && (state.auto||j.manual));
    if(state.progress && !state.progress.finished){
      state.progress.total=state.progress.done+state.queue.length;
      if(!state.queue.length)state.progress.finished=Date.now();
    }
    if(!state.enabled){delete state.progress;state.results=[];state.next=null;void context?.close().catch(()=>{});}
    else if(!state.next || state.interval!==m.interval)state.next=m.next||Date.now()+m.interval;
    state.interval=Math.max(1800000,m.interval);
    state.limit=Math.max(1,Math.min(10,Math.floor(m.limit)||2));
    if(old!==JSON.stringify(state))save();
  }
  if(m.cmd==='control'){
    const run=state.progress;
    if(!run || run.finished || run.started!==m.started || !["pause","resume","cancel"].includes(m.action)) return {ok:false};
    run.paused=m.action==="pause";
    if(m.action==="cancel"){
      state.queue=[];
      state.retryErrors={};delete state.retryAt;
      run.cancelled=true;run.finished=Date.now();
      if(state.auto && state.next<=run.finished) state.next=run.finished+state.interval;
      void context?.close().catch(()=>{});
    }
    save();
  }
  if(m.cmd==='run'){
    const items=state.items.filter(p=>!m.id||p.id===m.id);
    if(!state.enabled || !items.length) return {ok:false};
    if(!m.id){delete state.retryAt;delete state.retryErrors;state.last=Date.now();state.failed=state.success=0;}
    enqueue(items,true,!m.id);
  }
  if(m.cmd==='ack'){state.results.splice(0,m.count);save();}
  void tick();
  const {auth,last,next,error,failed,success,lastFailure}=state;
  return {ok:true,retryAt:state.auto && Object.keys(state.retryErrors||{}).length && state.retryAt < state.next ? state.retryAt : null,checkingAuth,progress:state.progress,headless:state.headless!==false,login,auth,last,next,error,failed,success,lastFailure,pending:state.queue.length,
    results:m.cmd==='poll'?state.results.slice(0,100):[]};
}
fs.rmSync('service.sock',{force:true});
net.createServer({allowHalfOpen:true},socket=>{
  let input='';
  socket.setEncoding('utf8').on('error',()=>{}).on('data',chunk=>input+=chunk).on('end',()=>{
    try{socket.end(JSON.stringify(handle(JSON.parse(input))));}catch{socket.end('{"ok":false}');}
  });
}).listen('service.sock');
setInterval(tick,15000);void tick();
