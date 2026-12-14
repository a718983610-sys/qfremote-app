import {test,expect} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const web=fileURLToPath(new URL('../',import.meta.url));
const origin='https://fixture.invalid';
const state=page=>page.locator('#svcState');
async function open(page){
  const errors=[],writes=[];
  page.on('pageerror',error=>errors.push(String(error)));
  await page.clock.install();
  await page.addInitScript(()=>{
    localStorage.setItem('qf-console-cache',JSON.stringify({user:'sample',displayName:'隔离夹具'}));
    const fetchReal=window.fetch.bind(window);
    window.healthChecks=[];
    window.fixtureOnline=true;
    Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>window.fixtureOnline});
    window.fetch=(url,opts)=>{
      if(new URL(url,location.href).pathname!='/health')return fetchReal(url,opts);
      // Intentionally do not reject on abort: exercise the stale-request guard independently.
      return new Promise(resolve=>window.healthChecks.push({resolve,opts,startedAt:Date.now()}));
    };
  });
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(p==='/points/api/heartbeat'&&req.method()==='POST')return route.fulfill({status:405,json:{ok:false}}); // existing shell timer; no loyalty mutation
    if(req.method()!=='GET'){writes.push(p);return route.fulfill({status:405,json:{ok:false}});}
    if(p==='/'||/\.(mjs|js|css|png|html|json|ico|svg)$/.test(p)){
      const file=path.resolve(web,p==='/'?'index.html':p.slice(1));
      if(!file.startsWith(web)||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if(p==='/license/api/me')return route.fulfill({json:{ok:true,username:'sample',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'}}});
    if(p==='/home/api/stats')return route.fulfill({json:{ok:true,user:'sample',displayName:'隔离夹具',devices:[],isAdmin:false}});
    if(p.startsWith('/fixture/api/'))return route.fulfill({status:Number(p.split('/').pop()),json:{ok:false}});
    return route.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#home');
  await expect(page.locator('#homeSec')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>window.healthChecks.length)).toBe(1);
  return {errors,writes};
}
const health = (page,i,status=200,json={ok:true}) => page.evaluate(({i,status,json})=>window.healthChecks[i].resolve({status,ok:status>=200&&status<300,json:async()=>json}),{i,status,json});
const tick = async (page,want)=>{
  const elapsed=await page.evaluate(()=>Date.now()-window.healthChecks.at(-1).startedAt);
  await page.clock.runFor(Math.max(1,60100-elapsed));
  await expect.poll(()=>page.evaluate(()=>window.healthChecks.length)).toBe(want);
};
const clean=r=>{expect(r.errors).toEqual([]);expect(r.writes).toEqual([]);};
test('business 401, 404 and 503 do not paint the dedicated probe lamp',async({page})=>{
  const r=await open(page);
  await expect(state(page)).toHaveText('服务状态未知');
  for(const st of [401,404,503]){
    await page.evaluate(st=>api('/fixture/api/'+st,{retry:false}),st);
    await expect(state(page)).toHaveText('服务状态未知');
  }
  await health(page,0);
  await expect(state(page)).toHaveText('接口探活通过');
  await expect(state(page)).toHaveAttribute('title',/不代表全部业务正常/);
  await page.evaluate(()=>api('/fixture/api/503',{retry:false}));
  await expect(state(page)).toHaveText('接口探活通过');
  expect(await page.evaluate(()=>window.healthChecks[0].opts.credentials)).toBe('omit');
  clean(r);
});
test('HTTP-only success or a malformed health body cannot pass the check; two failures and recovery are distinct',async({page})=>{
  const r=await open(page);
  await health(page,0,204);
  await expect(state(page)).toHaveText('服务状态未知');
  await tick(page,2);
  await health(page,1,200,{ok:'true'});
  await expect(state(page)).toHaveText('接口探活未通过');
  await tick(page,3);
  await health(page,2);
  await expect(state(page)).toHaveText('接口探活通过');
  clean(r);
});
test('first failure after a recent valid health changes green to unknown',async({page})=>{
  const r=await open(page);
  await health(page,0);
  await expect(state(page)).toHaveText('接口探活通过');
  await tick(page,2);
  await health(page,1,503);
  await expect(state(page)).toHaveText('服务状态未知');
  clean(r);
});
test('5 second deadline includes the health response body and late success is ignored',async({page})=>{
  const r=await open(page);
  await page.evaluate(()=>window.healthChecks[0].resolve({status:200,ok:true,json:()=>new Promise(resolve=>{window.finishBody=resolve;})}));
  await expect.poll(()=>page.evaluate(()=>typeof window.finishBody)).toBe('function');
  await page.clock.runFor(5001);
  expect(await page.evaluate(()=>window.healthChecks[0].opts.signal.aborted)).toBe(true);
  await page.evaluate(()=>window.finishBody({ok:true}));
  await expect(state(page)).toHaveText('服务状态未知');
  await tick(page,2);
  await health(page,1);
  await expect(state(page)).toHaveText('接口探活通过');
  clean(r);
});
test('offline invalidates the old probe; online checks immediately and no late old result overrides it',async({page})=>{
  const r=await open(page);
  await page.evaluate(()=>{window.fixtureOnline=false;window.dispatchEvent(new Event('offline'));});
  await expect(state(page)).toHaveText('网络已断开');
  expect(await page.evaluate(()=>window.healthChecks[0].opts.signal.aborted)).toBe(true);
  await page.evaluate(()=>{window.fixtureOnline=true;window.dispatchEvent(new Event('online'));});
  await expect(state(page)).toHaveText('服务状态未知');
  await expect.poll(()=>page.evaluate(()=>window.healthChecks.length)).toBe(2);
  await health(page,0,200,{ok:true});
  await expect(state(page)).toHaveText('服务状态未知');
  await health(page,1,200,{ok:true});
  await expect(state(page)).toHaveText('接口探活通过');
  clean(r);
});
