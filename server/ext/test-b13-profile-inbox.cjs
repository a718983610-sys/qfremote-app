'use strict';
// node --test server/ext/test-b13-profile-inbox.cjs (Playwright in ../webapp/tests).
// Real /admin HTML + isolated GET projection. No listening server, account,
// decision, image retrieval, or requests outside the intercepted fixture.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require(require.resolve('playwright', { paths: [path.resolve(__dirname, '../webapp/tests')] }));
const { adminPageHtml } = require('./page');
const { createProfileCore } = require('./profile-core');
const endpoint = '/admin/api/profile-appeals';
const now = Date.UTC(2026, 11, 13, 12);
const sample = { id:'pm_1', username:'fixture', kind:'nickname', status:'rejected', appealStatus:'pending',
  category:'样例类别', nickname:'云 & 星', appealedAt:now, appealNote:'复核原文' };
const ok = (...appeals) => ({ json:{ok:true, appeals} });
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.QF_CHROMIUM || undefined }); });
after(async () => { if (browser) await browser.close(); });

function projected(t, items) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-inbox-'));
  t.after(() => fs.rmSync(dataDir, { recursive:true, force:true }));
  fs.writeFileSync(path.join(dataDir, 'profile-mod.json'), JSON.stringify({ seq:items.length, items }));
  const core = createProfileCore({ dataDir });
  const src = fs.readFileSync(path.join(__dirname,'server.js'), 'utf8');
  const block = src.match(/if \(req\.method === 'GET' && p === '\/admin\/api\/profile-appeals'\) \{[\s\S]*?\n      \}/)[0];
  const route = new Function('req','p','res','profileCore','sendJson', block);
  return route({method:'GET'}, endpoint, {}, core, (_,status,json) => ({status,json}));
}

async function open(t, receipt, hash='profileAppeals', width=360) {
  const page = await browser.newPage({ viewport:{ width, height:740 } });
  page.setDefaultTimeout(2500);
  const errors = [], reads = [];
  const fixture = { receipt, page, reads };
  page.on('pageerror', err => errors.push(String(err)));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.origin !== 'https://fixture.invalid') { errors.push(url.origin); return route.abort(); }
    // The unrelated forum widget automatically asks for SSO; never forward it.
    if (p === '/api/forum/sso-token') return route.fulfill({ json:{ok:false} });
    if (req.method() !== 'GET') { errors.push(req.method()+' '+p); return route.abort(); }
    if (p === '/admin') return route.fulfill({ contentType:'text/html; charset=utf-8', body:adminPageHtml() });
    if (p === endpoint) {
      reads.push(p);
      return typeof fixture.receipt === 'function' ? fixture.receipt(route) : route.fulfill(fixture.receipt);
    }
    if (p.includes('profile-mod')) errors.push('unexpected image read');
    return route.fulfill({status:503, json:{ok:false}});
  });
  await page.goto('https://fixture.invalid/admin#'+hash);
  return fixture;
}
const state = (page, text) => page.locator('#profileState').filter({hasText:text}).waitFor();
const refresh = page => page.locator('#profileRefresh').click();

test('actual GET projection → original nickname, rejection category, notes and queue order', async t => {
  const { nickname, ...row } = sample;
  const data = projected(t, [
    { ...row, nicknameSnapshot:nickname },
    { ...row, id:'pm_2', username:'earlier', nicknameSnapshot:'花与月', appealedAt:now-1000 },
    { ...row, id:'pm_3', nicknameSnapshot:'not pending', appealStatus:'approved' }
  ]);
  assert.equal(data.status,200);
  assert.equal(data.json.appeals.length,2);
  assert.equal(data.json.appeals[1].nickname,nickname);
  assert.ok(!('snapshotText' in data.json.appeals[1]));
  const {page} = await open(t,data);
  const rows = page.locator('#profileAppeals .row');
  await rows.first().waitFor({state:'attached'});
  assert.match(await rows.first().textContent(), /花与月/);
  assert.match(await rows.last().textContent(), /「云 & 星」.*驳回类别：样例类别.*申诉说明：复核原文/);
  assert.equal(await rows.last().locator('[data-id="pm_1"]').count(),2);
  assert.equal(await page.locator('#cnt-profileAppeals').innerText(),'2');
  assert.equal(await page.locator('#profileAppeals').isVisible(), true);
  assert.equal(await page.locator('#payOrders').isVisible(), false);
});
test('independent navigation and legacy order link, narrow layout and large type',async t => {
  const {page} = await open(t,ok({...sample,appealNote:'说明'.repeat(100),username:'u'.repeat(60)}),'payOrders',320);
  assert.equal(await page.locator('#payOrders').isVisible(),true);
  await page.locator('[data-nav="profileAppeals"]').click();
  await state(page,'待审 1 条');
  assert.equal(new URL(page.url()).hash,'#profileAppeals');
  await page.addStyleTag({content:'#profileAppeals * {font-size: 22px !important}'});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
  assert.ok(await page.locator('#profileAppeals button, #profileRefresh').evaluateAll(xs=>xs.every(x=>x.offsetHeight>=44)));
  await page.locator('[data-nav="orders"]').click();
  assert.equal(await page.locator('#profileAppeals').isVisible(),false);
  assert.equal(await page.locator('#payOrders').isVisible(),true);
});
test('avatar is manual only; missing or conflicting originals never show empty quotes or decision controls',async t => {
  const avatar = {...sample, kind:'avatar', nickname:null};
  const {page} = await open(t,ok(
    {...avatar,hasSnapshot:true},
    {...avatar,id:'pm_2',hasSnapshot:false},
    {...sample,id:'pm_3',nickname:null},
    {...sample,id:'pm_4',snapshotText:'另一条'},
    {...sample,id:'pm_5',nickname:undefined,snapshotText:'兼容原文'}
  ),'profile-appeals');
  await state(page,'待审 5 条');
  const rows = page.locator('#profileAppeals .row');
  assert.equal(await rows.locator('a').count(),1);
  assert.equal(await rows.first().locator('a').getAttribute('href'),'/admin/api/profile-mod/pm_1/snapshot');
  for(const i of [1,2,3]){
    assert.match(await rows.nth(i).innerText(), /请刷新后核对原件/);
    assert.doesNotMatch(await rows.nth(i).innerText(), /「」|undefined|null/);
    assert.equal(await rows.nth(i).locator('button,a').count(),0);
  }
  assert.match(await rows.last().innerText(), /「兼容原文」/);
});
test('read limit is not a verified total; true empty clears the badge',async t => {
  const rows = Array.from({length:51},(_,i)=>({...sample,id:'pm_'+(i+1),nicknameSnapshot:'样例',appealedAt:now+i}));
  const f = await open(t,projected(t,rows));
  await state(f.page,'前 50 条');
  assert.equal(await f.page.locator('#profileAppeals .row').count(),50);
  assert.equal(await f.page.locator('#cnt-profileAppeals').innerText(),'50+');
  f.receipt = ok();
  await refresh(f.page);
  await state(f.page,'现在没有待审');
  assert.equal(await f.page.locator('#cnt-profileAppeals').isVisible(),false);
  assert.equal(await f.page.locator('#profileAppeals .row').count(),0);
});
for(const [label,receipt] of [
  ['HTTP failure with empty success body',{...ok(),status:503}],
  ['invalid JSON',{contentType:'application/json', body:'{'}],
  ['string ok',{json:{ok:'true',appeals:[]}}],
  ['duplicate identity',ok(sample,sample)],
  ['wrong type',ok({...sample,kind:'future'})],
  ['missing identity',ok({...sample,id:''})],
  ['not pending',ok({...sample,appealStatus:'approved'})],
  ['not rejected',ok({...sample,status:'approved'})],
  ['invalid timestamp',ok({...sample,appealedAt:1e17})],
  ['offline',route=>route.abort()]
]) test(label+' → clears old actions and count; manual retry recovers',async t=>{
  const f = await open(t,ok(sample));
  await state(f.page,'待审 1 条');
  f.receipt = receipt;
  await refresh(f.page);
  await state(f.page,'暂时无法确认');
  assert.equal(await f.page.locator('#cnt-profileAppeals').isVisible(),false);
  assert.equal(await f.page.locator('#profileAppeals button').count(),0);
  assert.equal(await f.page.locator('#profileRefresh').innerText(),'重新加载');
  f.receipt = ok(sample);
  await refresh(f.page);
  await state(f.page,'待审 1 条');
  assert.equal(f.reads.length,3);
});
test('late older read and body timeout cannot overwrite a newer list',async t=>{
  const {page} = await open(t,ok(sample));
  await state(page,'待审 1 条');
  await page.evaluate(() => {
    const realFetch = window.fetch;
    window.fetch = () => Promise.resolve({status:200,json:()=>new Promise(resolve=>{window.finishBody=resolve;})});
    window.oldRead = window.loadProfileAppeals();
    window.fetch = realFetch;
  });
  await state(page,'正在读取');
  assert.equal(await page.locator('#profileAppeals button').count(),0);
  await refresh(page);
  await state(page,'待审 1 条');
  await page.evaluate(async()=>{window.finishBody({ok:true,appeals:[]}); await window.oldRead;});
  await state(page,'待审 1 条');
  await page.evaluate(async()=>{
    const realFetch = window.fetch;
    window.API_TIMEOUT_MS = 30;
    window.fetch = () => Promise.resolve({status:200,json:()=>new Promise(()=>{})});
    try { await window.loadProfileAppeals(); } finally { window.fetch=realFetch; }
  });
  await state(page,'超时');
  await refresh(page);
  await state(page,'待审 1 条');
});
