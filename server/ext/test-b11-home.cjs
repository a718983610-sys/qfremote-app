'use strict';
// node --test server/ext/test-b11-home.cjs (Playwright from server/webapp/tests).
// Render the actual /home document. All reads use isolated fixtures, no POST,
// account credentials, running services, installation or production data.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const os = require('node:os');
const { chromium } = require(require.resolve('playwright', { paths: [path.resolve(__dirname, '../webapp/tests')] }));
const { homePageHtml } = require('./home-page');
const { createLicenseCore, maskKey } = require('./license-core');
const me = '/license/api/me', stats = '/home/api/stats', transfers = '/license/api/transfers';
const release = '/release.json', points = '/points/api/me';
const standard = { ok: true, username: 'fixture', planName: 'QFRemote 试用套餐', hasKey: false, displayStatus: '正常',
  slots: { pc: 0, mobile: 0, pcMax: 2, mobileMax: 2 }, webEnabled: false, trialExpiresMs: Date.now()+86400000 };
const profile = { ok: true, user: 'fixture', displayName: '测试用户', isAdmin: false,
  devices: [], groups: [], deviceCount: 0, onlineCount: 0, storageBytes: 0, lastLoginMs: null };
const empty = { ok: true, incoming: [], outgoing: [], keys: [] };
const key = { keyId: 'item', planName: '7 日套餐', masked: 'QF-••••', transferable: true };
const pending = { ...key, id: 'row1', from: 'fixture', to: 'recipient', status: 'pending', createdAt: Date.now() };
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.QF_CHROMIUM || undefined }); });
after(async () => { if (browser) await browser.close(); });

async function open(t, custom = {}, width = 390) {
  const routes = { [me]: standard, [stats]: profile, [transfers]: empty,
    [release]: { version: '2.4.4' }, [points]: { ok: true, user: 'fixture', points: 0, earn: { balance: 0 } }, ...custom };
  const page = await browser.newPage({ viewport: { width, height: 720 } });
  const errors = [], calls = [];
  page.setDefaultTimeout(2000);
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), p = url.pathname;
    if (url.hostname !== 'home.test' || request.method() !== 'GET') {
      errors.push('unexpected request: ' + p); return route.abort();
    }
    if (p === '/home') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: homePageHtml() });
    const value = routes[p];
    if (!value) { errors.push('unexpected path ' + p); return route.abort(); }
    calls.push(p);
    return typeof value === 'function' ? value(route) : route.fulfill({ json: value });
  });
  await page.goto('http://home.test/home');
  await page.waitForFunction(() => document.querySelector('#licPlan').textContent !== '正在读取…' ||
    document.querySelector('#qfToast').textContent !== '');
  return { page, routes, calls };
}
async function shown(page, selector, text) {
  await page.locator(selector).filter({ hasText: text }).first().waitFor({ state: 'attached' });
}
const failHTTP = json => route => route.fulfill({ status: 503, json });
const resume = page => page.evaluate(() => {
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
});

test('transfer projection considers pending keys even outside the 20 most recent rows', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b11-transfer-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lic = createLicenseCore({ dir, mirrorFile: path.join(dir,'mirror.json'), allowEmptyState:true });
  const now = Date.now(), auth = { user: 'fixture' };
  // Seed an offline read projection. No claim, cancellation or transfer endpoint.
  const state = lic.state();
  for(const name of ['held','available','gift','used','dead']) {
    state.keys[name] = { id: name, username: auth.user, planName: '7 日套餐', str: 'fixture-masked-only',
      source: name === 'gift' ? 'free' : 'paid', transferredOnce: name === 'used',
      lifecycle: name === 'dead' ? 'revoked' : 'unactivated' };
  }
  state.transfers.push({ ...pending, keyId:'held', createdAt: now-5000 });
  for(let n=0;n<20;n++) state.transfers.push({ ...pending, keyId:'old', status:'cancelled', id:'old'+n, createdAt:now-n });
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const code = src.match(/if \(req\.method === 'GET' && p === '\/license\/api\/transfers'\) \{[\s\S]*?\n      \}/)[0];
  const get = () => vm.runInNewContext('(function(){'+code+'})()', {
    req: {method:'GET'}, p: transfers, lic, licMaskKey: maskKey, auth, now, res:{},
    sendJson(_,status,body){ assert.equal(status,200); return body; }
  });
  const result = get();
  assert.equal(result.outgoing.length,20);
  assert.ok(!result.outgoing.some(t => t.keyId==='held'));
  assert.deepEqual(Object.fromEntries(result.keys.map(k=>[k.keyId,k.transferable])),
    {held:false, available:true, gift:false, used:false, dead:false});
  assert.equal(result.keys.some(k=>Object.hasOwn(k,'str')),false);
  state.transfers[0].status='cancelled';
  assert.equal(get().keys.find(k=>k.keyId==='held').transferable,true);
});
test('Pro null limits survive card, subtitle and dialog without inventing remote Web eligibility', async t => {
  const {page} = await open(t,{[me]:{...standard, slots:{pc:5,pcUsed:5,mobile:3,mobileUsed:3,pcMax:null,mobileMax:null},
    entitlement:{proActive:true,pcMax:null,mobileMax:null}}});
  for(const selector of ['#licSlots','[data-licsub="slots"]']) assert.match(await page.locator(selector).innerText(),/5 \/ 不限.*3 \/ 不限/);
  await page.locator('[data-lic="slots"]').click();
  assert.match(await page.locator('#dBody').innerText(),/5 \/ 不限.*3 \/ 不限/);
  await page.locator('#dBtns button').click();
  assert.match(await page.locator('#trialBar').innerText(),/试用不含网页版远程控制/);
  await page.locator('[data-lic="web"]').click();
  assert.match(await page.locator('#dBody').innerText(),/未开通/);
  assert.doesNotMatch(await page.locator('#dBody').innerText(),/购买后即可/);
});
test('missing limits or Web evidence never become 0/2, perpetual validity or a false negative; independent retry preserves overage',async t=>{
  const {page,routes}=await open(t,{[me]:{...standard,planName:'7 日套餐',hasKey:true,slots:{},webEnabled:null}});
  assert.equal(await page.locator('#licRemain').innerText(),'—');
  assert.match(await page.locator('#licWeb').innerText(),/未确认/);
  assert.match(await page.locator('#licSlots').innerText(),/未确认/);
  routes[me]={...standard,slots:{pc:4,pcMax:2,mobile:0,mobileMax:2}};
  await page.locator('#licRetry').click();
  await shown(page,'#licSlots','4 / 2');
  assert.equal(await page.locator('#licRetry').isVisible(),false);
});
test('error envelopes and a partial transfer read cannot advertise empty or usable data',async t=>{
  const {page,routes}=await open(t,{[me]:failHTTP(standard),[transfers]:{...empty,outgoing:null,keys:[key]}});
  assert.match(await page.locator('#licStatus').innerText(),/^—$/);
  await shown(page,'#trOut','尚未确认');
  assert.equal(await page.locator('#trSend').isDisabled(),true);
  routes[transfers]={...empty,keys:[key],outgoing:[pending]};
  await page.locator('#trRetry').click();
  await shown(page,'#trOut','待领取');
  assert.equal(await page.locator('#trSend').isDisabled(),true);
  assert.equal(await page.locator('[data-trcancel]').count(),1);
});
test('the true empty state differs from a failed device read even while searching and filtering',async t=>{
  const {page,routes}=await open(t,{[stats]:{...profile,devices:null,groups:null,deviceCount:null,onlineCount:null}});
  await shown(page,'#devList','尚未确认');
  await page.locator('#qfSearch').fill('NotMatched');
  assert.doesNotMatch(await page.locator('#devList').innerText(),/暂无设备/);
  assert.equal(await page.locator('#noResult').isVisible(),false);
  assert.match(await page.locator('#storageText').innerText(),/0 B/);
  routes[stats]=profile;
  await page.locator('#devRetry').click();
  await shown(page,'#devList','暂无设备');
  assert.equal(await page.locator('#statOnline').innerText(),'0 台');
  assert.equal(await page.locator('#noResult').isVisible(),true);
});
test('stale devices are not online or actionable; valid rows still filter by name and exact group', async t=>{
  const one={nodeid:'one',name:'同名',os:'Apple',group:'甲&乙',online:true,stale:true};
  const two={...one,nodeid:'two',group:'丙',os:'Windows',stale:false};
  const {page,routes}=await open(t,{[stats]:{...profile,devices:[one,two],deviceCount:2,onlineCount:2,groups:['甲&乙','丙']}});
  await shown(page,'#statOnline','待确认');
  assert.equal(await page.locator('[data-deldev]').count(),1);
  assert.equal(await page.locator('[data-deldev]').getAttribute('data-deldev'),'two');
  await page.locator('[data-group="甲&乙"]').click();
  await page.locator('#qfSearch').fill('Windows');
  assert.match(await page.locator('#devList').innerText(),/当前筛选/);
  await page.locator('[data-group="丙"]').click();
  assert.equal(await page.locator('[data-deldev]').count(),1);
  routes[stats]=route=>route.abort();
  await page.locator('#devRetry').click();
  await shown(page,'#devList','尚未确认');
  await page.locator('#qfSearch').fill('');
  assert.equal(await page.locator('[data-deldev]').count(),0);
  assert.equal(await page.locator('#devGroups button').count(),0);
  assert.equal(await page.locator('#homeSync').innerText(),'未同步');
});
test('history restoration invalidates old snapshots and ignores an out-of-order device response',async t=>{
  let resolveFirst;
  const first = new Promise(resolve=>{resolveFirst=resolve});
  const {page,routes}=await open(t,{[stats]:route=>resolveFirst(route),[transfers]:{...empty,keys:[key],outgoing:[{...pending,keyId:'other'}]}});
  const read = await first;
  await shown(page,'#trOut','待领取');
  assert.equal(await page.locator('#trSend').isEnabled(),true);
  routes[stats]=profile;
  routes[transfers]=failHTTP(empty);
  routes[me]=route=>route.fulfill({body:'not-json'});
  await resume(page);
  await shown(page,'#trOut','尚未确认');
  await shown(page,'#licSlots','未确认');
  await shown(page,'#statOnline','0 台');
  const settled=page.waitForEvent('requestfinished',r=>new URL(r.url()).pathname===stats);
  await read.fulfill({json:{...profile,displayName:'旧资料',isAdmin:true}});
  await settled;
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await page.locator('#heroName').innerText(),'测试用户');
  assert.equal(await page.locator('#adminStrip').isVisible(),false);
  assert.equal(await page.locator('#trSend').isDisabled(),true);
  assert.equal(await page.locator('#trKeySel option').count(),0);
  assert.equal(await page.locator('[data-trcancel]').count(),0);
});
test('points do not treat a malformed balance as zero; release manifest is not the installed version',async t=>{
  const {page,routes}=await open(t,{[points]:{ok:true,user:'fixture',points:3,earn:{balance:0}}});
  await shown(page,'[data-more="update"]','2.4.4');
  assert.doesNotMatch(await page.locator('[data-more="update"]').innerText(),/已是最新|当前版本/);
  await page.locator('[data-quick="points"]').click();
  await shown(page,'#qfToast','积分暂时无法确认');
  assert.equal(await page.locator('#qfMask').isVisible(),false);
  routes[points]={ok:true,user:'fixture',points:0,earn:{balance:0}};
  await page.locator('[data-quick="points"]').click();
  await shown(page,'#dBody','当前积分：0');
  await page.locator('#dBtns button').click();
  routes[release]=failHTTP({version:'99.0.0'});
  await page.locator('[data-more="update"]').click();
  await shown(page,'[data-more="update"]','未确认');
  await page.locator('[data-more="about"]').click();
  assert.doesNotMatch(await page.locator('#dBody').innerText(),/2\.4\.4|99\.0\.0/);
});
test('long labels and retry controls fit narrow screens; search cannot restore hidden activation entry',async t=>{
  const {page}=await open(t,{[stats]:{...profile,displayName:'longlabel'.repeat(10)},
    [me]:{...standard,slots:null,hasKey:true,keyPlan:'permanent',keyLifecycle:'activated',planName:'7 日套餐'},
    [transfers]:{...empty,keys:[{...key,planName:'longlabel'.repeat(10)}]}},320);
  await page.locator('#qfSearch').fill('密钥');
  await page.locator('#qfSearch').fill('');
  assert.equal(await page.locator('[data-lic="activate"]').isVisible(),false);
  assert.equal(await page.locator('[data-lic="buy"]').isVisible(),false);
  const leaks=await page.evaluate(()=>[...document.querySelectorAll('body *')].filter(el=>el.getBoundingClientRect().right>innerWidth+1).slice(0,15).map(el=>[el.tagName,el.id,el.className,el.getBoundingClientRect().right]));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,JSON.stringify(leaks));
  assert.ok((await page.locator('#licRetry').boundingBox()).height>=44);
});
test('null limits require explicit current Pro confirmation; missing, contradictory and expired receipts stay unknown', async t=>{
  const slots = {pc:3,mobile:4,pcMax:null,mobileMax:null};
  const {page,routes}=await open(t,{[me]:{...standard,slots}});
  for (const entitlement of [{proActive:false,pcMax:null,mobileMax:null},
    {proActive:true,pcMax:2,mobileMax:null},{proActive:true,pcMax:null,mobileMax:null,proUntil:1}]) {
    assert.equal(await page.locator('#licSlots').innerText(),'设备名额未确认');
    routes[me]={...standard,slots,entitlement};
    await page.locator('#licRetry').click();
    await page.locator('#licRetry').waitFor();
  }
  assert.equal(await page.locator('#licSlots').innerText(),'设备名额未确认');
});
for (const signal of [{persisted:false},{forceLogout:true}]) {
  test('points '+'with '+Object.keys(signal)[0]+' do not show an unconfirmed balance',async t=>{
    const {page}=await open(t,{[points]:{ok:true,user:'fixture',points:5,earn:{balance:5},...signal}});
    await page.locator('[data-quick="points"]').click();
    await shown(page,'#qfToast','积分暂时无法确认');
    assert.equal(await page.locator('#qfMask').isVisible(),false);
  });
}
test('recorded expiry invalidates a still-open Pro card and dialog without auto-refreshing or inventing a downgrade', async t=>{
  const {page,routes,calls}=await open(t);
  const start=new Date();
  await page.clock.install({time:start});
  routes[me]={...standard, slots:{pc:5,pcMax:null,mobile:4,mobileMax:null},
    entitlement:{proActive:true,proUntil:start.getTime()+60000,pcMax:null,mobileMax:null}};
  await resume(page);
  await shown(page,'#licSlots','不限');
  await page.locator('[data-lic="slots"]').click();
  assert.match(await page.locator('#dBody').innerText(),/5 \/ 不限/);
  await page.clock.fastForward(62000);
  await shown(page,'#licSlots','未确认');
  assert.doesNotMatch(await page.locator('#dBody').innerText(),/不限|0 \/ 2/);
  assert.equal(calls.filter(p=>p===me).length,2);
  await page.locator('#dBtns button').click();
  assert.equal(await page.locator('#licRetry').isVisible(),true);
});
