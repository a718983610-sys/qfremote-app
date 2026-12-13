// Use the real 3.0 browser entry and the pure server calendar projection.
// All network traffic terminates at the fixture; no accounts or rewards.
import {test, expect} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import growth from '../../ext/growth-core.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://fixture.invalid';
const api = '/growth/api/activity', details = '/growth/activity';
const cutoff = Date.parse('2030-01-02T00:00:00+08:00');
const open = {ok:true, ...growth.activityState(cutoff-1, {launched:true})};
const pending = {ok:true, ...growth.activityState(cutoff-1, {launched:false})};
const ended = {ok:true, ...growth.activityState(cutoff, {launched:true})};
const paid = {ok:true, username:'sample', hasKey:true, webEnabled:true, decision:{allow:true,code:'OK'}};
const expired = {...paid, webEnabled:false, entitlement:{proActive:true}, decision:{allow:false,code:'G5'}};
const locked = {...expired, activeBan:{code:'B8',permanent:false}};
const card = '#pf-activity', status = '#pf-activity-status', entry = '#pf-activity-enter', retry = '#pf-activity-retry';
function deferred() {
  let release;
  const wait = new Promise(done=>{release=done;});
  return {release,wait};
}
async function fixture(page, proof={json:open}, account=paid) {
  const f = {account, proof, paths:[], external:[], errors:[]};
  page.on('pageerror', e=>f.errors.push(String(e)));
  await page.routeWebSocket('**/*',()=>{});
  await page.addInitScript(()=>{
    const initial=window.fetch.bind(window);
    window.growthRequests=[];
    window.fetch=(url, options={})=>{
      if (String(url).startsWith('/growth/')) {
        const {method,mode,credentials,cache,referrerPolicy,redirect}=options;
        window.growthRequests.push({method,mode,credentials,cache,referrerPolicy,redirect});
      }
      return initial(url, options);
    };
  });
  await page.route('**/*', async route=>{
    const req=route.request(), u=new URL(req.url());
    if (u.origin!==origin) { f.external.push(u.origin); return route.abort(); }
    const p=u.pathname;
    if (p.startsWith('/growth/')) {
      f.paths.push([req.method(),p+u.search]);
      if (p===api) {
        const result = await f.proof;
        if (result.abort) return route.abort();
        return route.fulfill(result);
      }
      if (p===details) return route.fulfill({contentType:'text/html',body:'<main>Public information only</main>'});
      return route.abort();
    }
    if (p==='/license/api/me') return route.fulfill({status:f.account?200:401, json:f.account || {ok:false}});
    if (p==='/home/api/stats') return route.fulfill({json:{ok:true,displayName:'Sample',isAdmin:false,devices:[]}});
    if (p==='/' || /\.(js|mjs|css|png|html|json|ico|svg)$/.test(p)) {
      const file=path.resolve(root,p==='/'?'index.html':p.slice(1));
      if (file.startsWith(root) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({path:file});
    }
    return route.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#home');
  await page.waitForFunction(()=>!document.getElementById('authRoot').hidden || !document.getElementById('shellRoot').hidden);
  expect(f.paths).toEqual([]);
  await page.evaluate(()=>{location.hash='#profile';});
  return f;
}
function clean(f,n,entered=false) {
  expect(f.errors).toEqual([]);
  expect(f.external).toEqual([]);
  const paths=Array.from({length:n},()=>['GET',api]);
  if (entered) paths.push(['GET',details]);
  expect(f.paths).toEqual(paths);
}
test('signed-in profile: no saved proof, public read, click rechecks, fixed destination only',async({page})=>{
  const f=await fixture(page,{json:{...open,title:'untrusted-label',url:'https://other.invalid/'}});
  await expect(page.locator(entry)).toBeVisible();
  await expect(page.locator(card)).toContainText('2030-01-01');
  await expect(page.locator(card)).not.toContainText('untrusted-label');
  expect(await page.evaluate(()=>window.growthRequests)).toEqual([{
    method:'GET',mode:'same-origin',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',redirect:'error'
  }]);
  const late=deferred();
  f.proof=late.wait;
  await page.locator(entry).click();
  await expect(page.locator(status)).toContainText('确认活动状态');
  await expect(page.locator(entry)).toHaveCount(0);
  await expect(page).toHaveURL(origin+'/#profile');
  late.release({json:open});
  await expect(page).toHaveURL(origin+details);
  await expect(page.locator('main')).toHaveText('Public information only');
  clean(f,2,true);
});
for(const [label,proof,copy] of [
  ['not launched',{json:pending},'暂未开放'],
  ['ended',{json:ended},'活动已结束'],
  ['503',{status:503,json:{ok:false,code:'GROWTH_UNAVAILABLE'}},'暂时无法确认'],
  ['response not exactly 200',{status:201,json:open},'暂时无法确认'],
  ['unverified redirect',{status:302,headers:{location:'/not-an-activity'},body:''},'暂时无法确认'],
  ['expired proxy response',{headers:{Age:'90'},json:open},'暂时无法确认'],
  ['bad JSON',{contentType:'application/json',body:'{'},'暂时无法确认'],
  ['service offline',{abort:true},'暂时无法确认'],
  ['missing flags',{json:{ok:true,state:'open'}},'暂时无法确认'],
  ['hidden open',{json:{...open,entranceVisible:false}},'暂时无法确认'],
  ['visible ended',{json:{...ended,entranceVisible:true}},'暂时无法确认'],
  ['auto extension',{json:{...open,automaticExtension:true}},'暂时无法确认'],
  ['wrong end',{json:{...open,endInclusive:'2030-01-02'}},'暂时无法确认'],
  ['unverified state',{json:{...open,state:'unknown'}},'暂时无法确认'],
  ['not successful',{json:{...open,ok:false}},'暂时无法确认'],
  ['stale local clock, server already past deadline',{headers:{Date:new Date(cutoff).toUTCString()},json:open},'活动已结束'],
]) {
  test(label+' does not present an activity link', async({page})=>{
    const f=await fixture(page,proof);
    await expect(page.locator(status)).toContainText(copy);
    await expect(page.locator(entry+', '+card+' a')).toHaveCount(0);
    clean(f,1);
  });
}
for (const [label,account] of [
  ['anonymous',null],['G5, still Pro',expired],['locked',locked],
  ['not purchased',{...paid,hasKey:false,webEnabled:false,decision:{allow:false,code:'G1'}}],
  ['software-only',{...paid,webEnabled:false}],['incomplete',{ok:true,username:'sample'}],
]) {
  test(label+' has neither profile activity nor growth requests', async({page})=>{
    const f=await fixture(page,{json:open},account);
    await expect(page.locator('#authRoot')).toBeVisible();
    await expect(page.locator('#shellRoot')).toBeHidden();
    await expect(page.locator(card)).toHaveCount(0);
    clean(f,0);
  });
}
test('a second proof of closure cancels navigation',async({page})=>{
  const f=await fixture(page);
  await expect(page.locator(entry)).toBeVisible(); f.proof={json:ended};
  await page.locator(entry).click();
  await expect(page.locator(status)).toHaveText('活动已结束');
  await expect(page.locator(entry)).toHaveCount(0);
  await expect(page).toHaveURL(origin+'/#profile');
  clean(f,2);
});
test('retry repairs the indicator only, not an implicit click-through', async({page})=>{
  const f=await fixture(page,{status:503,json:{ok:false}});
  await expect(page.locator(retry)).toBeVisible();
  f.proof={json:open}; await page.locator(retry).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(entry)).toBeVisible();
  await expect(page.locator(entry)).toBeFocused();
  await expect(page).toHaveURL(origin+'/#profile'); clean(f,2);
});
for (const [label,target] of [['expiry',expired],['switch',{...paid,username:'another'}],['freeze',locked],['route',null]]) {
  test('a late affirmative response cannot outlive '+label,async({page})=>{
    const f=await fixture(page);
    await expect(page.locator(entry)).toBeVisible();
    const late=deferred(); f.proof=late.wait;
    await page.locator(entry).click(); await expect.poll(()=>f.paths.length).toBe(2);
    f.proof={json:pending}; f.account=target;
    if (target) await page.evaluate(()=>checkSession(true,{force:true}));
    else await page.evaluate(()=>{location.hash='#home';});
    if (label==='switch') await expect(page.locator(status)).toContainText('暂未开放');
    else await expect(page.locator(card)).toHaveCount(0);
    late.release({json:open});
    await expect(page.locator(entry)).toHaveCount(0);
    await expect(page).not.toHaveURL(origin+details);
    clean(f,label==='switch'?3:2);
  });
}
test('suspended profile cannot restore a cached link on pageshow',async({page})=>{
  const f=await fixture(page);
  await expect(page.locator(entry)).toBeVisible();
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  await expect(page.locator(entry)).toHaveCount(0); f.proof={json:ended};
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await expect(page.locator(status)).toHaveText('活动已结束');
  clean(f,2);
});
test('the inclusive final day ends at Beijing midnight without a further click',async({page})=>{
  await page.clock.install({time:cutoff-4500});
  const f=await fixture(page);
  await expect(page.locator(entry)).toBeVisible();
  await page.clock.fastForward(5000);
  await expect(page.locator(status)).toHaveText('活动已结束');
  await expect(page.locator(entry)).toHaveCount(0);
  clean(f,1);
});
test('a stale open response cannot reopen the day after the deadline',async({page})=>{
  await page.clock.install({time:cutoff});
  const f=await fixture(page);
  await expect(page.locator(status)).toHaveText('活动已结束');
  await expect(page.locator(entry)).toHaveCount(0);
  clean(f,0);
});
test('a hung activity read times out with no retained link',async({page})=>{
  await page.clock.install({time:cutoff-60000});
  const f=await fixture(page);
  await expect(page.locator(entry)).toBeVisible();
  const hold=deferred(); f.proof=hold.wait;
  await page.locator(entry).click(); await expect.poll(()=>f.paths.length).toBe(2);
  await page.clock.fastForward(8500);
  await expect(page.locator(retry)).toBeVisible();
  hold.release({json:open});
  await expect(page.locator(entry)).toHaveCount(0);
  clean(f,2);
});
for(const width of [320,390,768,1440]) test('activity copy and action stay inside '+width+'px', async({page})=>{
  await page.setViewportSize({width,height:700});
  if (width===390||width===1440) await page.emulateMedia({colorScheme:'dark'});
  const f=await fixture(page);
  await expect(page.locator(entry)).toBeVisible();
  await page.locator(entry).scrollIntoViewIfNeeded();
  await expect(page.locator(entry)).toBeInViewport();
  const fits=await page.locator(card).evaluate(el=>{
    const b=el.getBoundingClientRect(), a=el.querySelector('button').getBoundingClientRect();
    return b.left>=-1 && b.right<=innerWidth+1 && a.left>=b.left && a.right<=b.right && a.height>=42 &&
      el.querySelector('small').scrollWidth<=el.querySelector('small').clientWidth+1;
  });
  expect(fits).toBe(true);
  clean(f,1);
});
test('a visible activity expires after a minute and never silently re-enters',async({page})=>{
  await page.clock.install({time:cutoff-300000});
  const f=await fixture(page);
  await expect(page.locator(entry)).toBeVisible();
  f.proof={json:pending};
  await page.clock.fastForward(60500);
  await expect(page.locator(status)).toContainText('暂未开放');
  await expect(page.locator(entry)).toHaveCount(0);
  await expect(page).toHaveURL(origin+'/#profile');
  clean(f,2);
});
test('the second proof must finish before the Beijing deadline',async({page})=>{
  await page.clock.install({time:cutoff-4500});
  const f=await fixture(page);
  await expect(page.locator(entry)).toBeVisible();
  const hold=deferred(); f.proof=hold.wait;
  await page.locator(entry).click(); await expect.poll(()=>f.paths.length).toBe(2);
  await page.clock.fastForward(5000);
  await expect(page.locator(status)).toHaveText('活动已结束');
  hold.release({json:open});
  await expect(page.locator(entry)).toHaveCount(0);
  await expect(page).toHaveURL(origin+'/#profile');
  clean(f,2);
});
test('English control and availability copy remain readable on a tablet',async({page})=>{
  await page.setViewportSize({width:768,height:700});
  const f=await fixture(page);
  await expect(page.locator(entry)).toBeVisible();
  await page.evaluate(()=>{location.hash='#home';});
  await expect(page.locator(card)).toHaveCount(0);
  expect(await page.evaluate(()=>qfLoadLocale('en'))).toBe(true);
  await page.evaluate(()=>{location.hash='#profile';});
  await expect(page.locator(entry)).toHaveText('Event details');
  await expect(page.locator(status)).toContainText('January 1, 2030 (Beijing time).');
  expect(await page.locator(status).evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  clean(f,2);
});
