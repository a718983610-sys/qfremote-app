'use strict';
// node --test server/ext/test-b15-forum-mute.cjs
// Only isolated loopback GETs and an intercepted /admin page. Test-only, synthetic accounts.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const { chromium } = require(require.resolve('playwright', {paths:[path.resolve(__dirname, '../webapp/tests')]}));
const { serviceFixture } = require('../../tests/service-fixture.cjs');
const { adminPageHtml } = require('./page');
const queue = '/api/forum/admin/queue';
const fixed = Date.UTC(2026, 11, 13, 8);
const always = { user:'fixture1', permanent:true, until:null, rejects30d:0 };
const timed = { user:'fixture2', permanent:false, until:fixed+60000, rejects30d:3 };
const receipt = (...muted) => ({json:{ok:true, mutedAsOf:fixed, muted}});
let browser;
before(async()=>{ browser = await chromium.launch({executablePath:process.env.QF_CHROMIUM || undefined}); });
after(async()=>{ if (browser) await browser.close(); });

async function open(t, response, hash='forum') {
  const page = await browser.newPage({viewport:{width:320,height:780},serviceWorkers:'block'});
  const f = {page,response,reads:0,bootstrap:0}, errors = [];
  page.setDefaultTimeout(3000);
  page.on('pageerror', e => errors.push(String(e)));
  t.after(async()=>{ await page.close(); assert.deepEqual(errors,[]); });
  await page.clock.install({time:new Date('2040-06-08T15:00:00Z')}); // deliberately not the server clock
  await page.route('**/*', async route=>{
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.origin !== 'https://fixture.invalid') { errors.push(url.origin); return route.abort(); }
    if (p === '/api/forum/sso-token' && req.method() === 'POST') {
      f.bootstrap++;
      return route.fulfill({json:{ok:false}});
    }
    if (req.method() !== 'GET') { errors.push(req.method()+' '+p); return route.abort(); }
    if (p === '/admin') return route.fulfill({contentType:'text/html; charset=utf-8',body:adminPageHtml()});
    if (p === queue) {
      f.reads++;
      return typeof f.response === 'function' ? f.response(route) : route.fulfill(f.response);
    }
    return route.fulfill({status:503,json:{ok:false}});
  });
  await page.goto('https://fixture.invalid/admin#'+hash);
  await settled(page);
  return f;
}
function settled(page) {
  return page.waitForFunction(()=>{
    const el = document.querySelector('#forumMute');
    return !el.textContent.includes('正在加载') && el.getAttribute('aria-busy') !== 'true';
  });
}
const state = page => page.locator('#forumMuteState').textContent();
const badge = page => page.locator('#cnt-forum').textContent();
const rows = page => page.locator('#forumMute [data-unmute]');
async function refresh(f,response) {
  f.response=response;
  await f.page.locator('#forumMuteRefresh').click();
  await settled(f.page);
}

test('real GET clock, rolling counts, active vs elapsed and manual refresh; no admin mutations',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'b15-forum-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const now=Date.now(), day=86400000;
  const profiles = {
    sky001:{mute:{permanent:true,until:null},rejectEvents:[now-2*day,now-31*day]},
    sky002:{mute:{permanent:false,until:now+day},rejectEvents:[]},
    sky003:{mute:{permanent:false,until:now-1},rejectEvents:[]},
    sky004:{mute:{permanent:false,until:null},rejectEvents:[]}
  };
  const original=JSON.stringify(profiles), file=path.join(dir,'profiles.json');
  fs.writeFileSync(file,original);
  const svc=await serviceFixture(t,'server/forum/server.js','QFFORUM_CONFIG',{config:{dataDir:dir}});
  const result=await svc.request(queue,{headers:{'X-Forum-Admin':'fixture-admin'}});
  assert.equal(result.status,200);
  assert.ok(Number.isSafeInteger(result.json.mutedAsOf) && result.json.mutedAsOf>=now && result.json.mutedAsOf<=Date.now());
  assert.deepEqual(result.json.muted.map(r=>[r.user,r.rejects30d]),[['sky001',1],['sky002',0]]);
  assert.equal(fs.readFileSync(file,'utf8'),original);
  const f=await open(t,{json:result.json},'forumMute'), {page}=f;
  assert.equal(await rows(page).count(),2);
  assert.equal(await badge(page),'2');
  assert.match(await page.locator('#forumMute').innerText(),/永久禁言[\s\S]*北京时间/);
  assert.ok(await page.locator('[data-nav="forum"].on').isVisible());
  await refresh(f,receipt());
  assert.match(await state(page),/查询时无人/);
  assert.equal(await badge(page),'');
  assert.equal(await rows(page).count(),0);
  assert.deepEqual([f.bootstrap,f.reads],[1,2]);
});

test('malformed receipts cannot present a verified empty list, visible controls, or a stale count',async t=>{
  const f=await open(t,{json:{muted:[]}}), {page}=f;
  assert.doesNotMatch(await page.locator('#forumMute').textContent(),/无人被禁言/);
  for(const response of [
    {status:503,...receipt(always)},{status:206,...receipt()},{body:'bad json'},
    {json:{ok:false,muted:[]}},{json:{ok:'false',muted:[]}},{json:{ok:true,muted:{}}},
    {json:{ok:true,mutedAsOf:null,muted:[]}},receipt(null),receipt(always,always),receipt(always,{...always,user:always.user.toUpperCase()}),
    receipt(always,{...timed,user:'  '}),receipt({...always,permanent:'false'}),
    receipt({...timed,until:null}),receipt({...timed,until:8640000000000001}),
    receipt({...timed,rejects30d:-1}),receipt({...timed,rejects30d:2.5}),receipt({...timed,rejects30d:'0'}),
    route=>route.abort()
  ]) {
    await refresh(f,response);
    assert.match(await state(page),/无法确认/);
    assert.equal(await rows(page).count(),0);
    assert.equal(await badge(page),'');
    assert.equal(await page.locator('#forumMuteRefresh').innerText(),'重新加载');
  }
  await refresh(f,receipt(always));
  assert.equal(await rows(page).count(),1);
  assert.equal(await badge(page),'1');
  assert.equal(f.bootstrap,1);
});

test('loading clears the previous count and list immediately; older success and failure cannot repaint',async t=>{
  const f=await open(t,receipt(always)), {page}=f;
  for (const old of [receipt(always),{status:503,json:{ok:false}}]) {
    let capture, release;
    const captured=new Promise(resolve=>{ capture=resolve; }), gate=new Promise(resolve=>{ release=resolve; });
    f.response=async route=>{ capture(); await gate; return route.fulfill(old); };
    await page.evaluate(()=>{ window.early=loadForumMute(true); });
    await captured;
    assert.equal(await badge(page),'');
    assert.equal(await rows(page).count(),0);
    assert.ok(await page.locator('#forumMuteRefresh').isDisabled());
    assert.match(await state(page),/正在核对/);
    f.response=receipt(timed);
    await page.evaluate(()=>loadForumMute(true));
    release();
    await page.evaluate(()=>window.early);
    assert.equal(await rows(page).first().getAttribute('data-unmute'),timed.user);
    assert.equal(await badge(page),'1');
  }
  await refresh(f,{status:503,json:{ok:false}});
  assert.equal(await badge(page),'');
  assert.equal(await rows(page).count(),0);
  assert.match(await state(page),/无法确认/);
});

test('expiry marks the snapshot unconfirmed, not empty; no automatic request and no stale timer after refresh',async t=>{
  const f=await open(t,receipt(timed,always)), {page}=f;
  assert.equal(await badge(page),'2');
  await page.clock.fastForward(61000);
  assert.equal(await badge(page),'');
  assert.equal(await rows(page).count(),0);
  assert.match(await state(page),/期限可能已到/);
  assert.equal(f.reads,1);
  await refresh(f,receipt({...timed,until:fixed}));
  assert.match(await state(page),/刷新核对/);
  await refresh(f,receipt(timed));
  await refresh(f,receipt(always));
  await page.clock.fastForward(61000);
  assert.equal(await badge(page),'1');
  assert.equal(await rows(page).first().getAttribute('data-unmute'),always.user);
  assert.equal(f.reads,4);
});

test('legacy HTTP Date, 30-day timer, long account and 22px type do not break narrow layout',async t=>{
  const user='sky&'+ 'x'.repeat(80), m={...timed,user,until:fixed+30*86400000};
  const f=await open(t,{json:{ok:true,muted:[m]},headers:{Date:new Date(fixed).toUTCString()}}), {page}=f;
  await page.addStyleTag({content:'[data-view="forum"] *{font-size:22px!important}'});
  assert.equal(await rows(page).count(),1);
  assert.equal(await rows(page).first().getAttribute('data-unmute'),user);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.ok(await page.locator('[data-view="forum"] button').evaluateAll(buttons=>buttons.every(b=>b.offsetHeight>=44)));
  await page.clock.fastForward(3000);
  assert.equal(await badge(page),'1');
  await refresh(f,{json:{ok:true,muted:[timed]},headers:{Date:'unknown'}});
  assert.match(await state(page),/无法确认/);
  await refresh(f,{json:{ok:true,muted:[]}});
  assert.match(await state(page),/查询时无人/);
});

test('case-colliding rows are unconfirmed rather than two active entries',async t=>{
  const {page}=await open(t,receipt(always,{...always,user:always.user.toUpperCase()}));
  assert.equal(await rows(page).count(),0);
  assert.equal(await badge(page),'');
  assert.match(await state(page),/无法确认/);
});

test('body timeout even without abort support, then 401 and manual recovery never replay sign-in',async t=>{
  const f=await open(t,receipt(always)), {page}=f;
  await page.evaluate(async()=>{
    const real=window.fetch, controller=window.AbortController, ms=window.API_TIMEOUT_MS;
    window.API_TIMEOUT_MS=40;
    window.AbortController=undefined;
    window.fetch=()=>Promise.resolve({status:200,json:()=>new Promise(()=>{})});
    try { await loadForumMute(true); }
    finally { window.fetch=real; window.AbortController=controller; window.API_TIMEOUT_MS=ms; }
  });
  assert.match(await state(page),/超时/);
  assert.equal(await badge(page),'');
  assert.equal(await rows(page).count(),0);
  await refresh(f,{status:401,json:{ok:false}});
  assert.match(await state(page),/重新打开站长管理页/);
  await refresh(f,receipt(always));
  assert.equal(await badge(page),'1');
  assert.equal(f.bootstrap,1);
});

test('clock rollback cannot extend a shortened window or declare an unmute; missing time is unresolved',async t=>{
  const f=await open(t,receipt(timed)), {page}=f;
  await page.evaluate(()=>{
    const original=Date.now;
    Date.now=()=>original()+45000;
    window.dispatchEvent(new Event('pageshow'));
    Date.now=()=>original()-30000;
    window.dispatchEvent(new Event('pageshow'));
  });
  assert.equal(await badge(page),'1');
  await page.clock.fastForward(20000);
  assert.match(await state(page),/期限可能已到/);
  assert.doesNotMatch(await state(page),/已解除|无人被禁言/);
  assert.equal(await rows(page).count(),0);
  assert.equal(f.reads,1);
  for (const headers of [{},{Date:'1'},{Date:'no-date'}]) {
    await refresh(f,{json:{ok:true,muted:[timed]},headers});
    assert.match(await state(page),/服务端时间/);
    assert.doesNotMatch(await page.locator('[data-view="forum"]').innerText(),/NaN|Invalid Date|无人被禁言/);
    assert.equal(await badge(page),'');
  }
  await refresh(f,{json:{ok:true,muted:[always]}});
  assert.match(await page.locator('#forumMute').innerText(),/永久禁言/);
});
