import {join} from 'node:path';
import {launch,sites} from './browser.mjs';

// Chrome owns the profile lock. Never attach to another running browser.
export async function transfer(groups) {
  const ctx=await launch(join(import.meta.dirname,'../profile'),true);
  try {
    const page=ctx.pages()[0] || await ctx.newPage();
    const client=await ctx.newCDPSession(page);
    const counts={};
    for(const {host,cookies} of groups){
      if(!sites.includes(host))continue;
      const allowed=new Set([host,host.replace(/^www\./,'')]);
      counts[host]=0;
      for(const c of cookies){
        const domain=c.domain.replace(/^\./,'');
        if(!allowed.has(domain) || c.partitionKey || c.session || !(c.expirationDate>Date.now()/1000))continue;
        const params={name:c.name,value:c.value,url:'https://'+domain+'/',path:c.path,
          secure:c.secure,httpOnly:c.httpOnly,expires:c.expirationDate,
          sameSite:({strict:'Strict',lax:'Lax',no_restriction:'None'})[c.sameSite]};
        if(!c.hostOnly)params.domain='.'+domain;
        const result=await client.send('Network.setCookie',params).catch(()=>null);
        if(result?.success)counts[host]++;
      }
    }
    return {ok:true,counts};
  }finally{await ctx.close();}
}
