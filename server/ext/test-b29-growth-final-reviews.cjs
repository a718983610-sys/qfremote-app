'use strict';
// QF_CHROMIUM=/path/to/chromium node --test server/ext/test-b29-growth-final-reviews.cjs
// Only the standalone admin document and the existing overview read branch.
// Temporary synthetic ledgers. No grant, decision, sign-in, keys or live service.
const {test,after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {chromium} = require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {createGrowthLedger} = require('./growth-ledger');
const {adminPageHtml} = require('./page');
const endpoint = '/admin/api/growth/overview';
const src = fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
const begin = src.indexOf('const nowGA = Date.now();'), end = src.indexOf('const bodyGA',begin);
assert.ok(begin > 0 && end > begin);
const read = new Function('req','p','growthLedger','Date','sendJson','res',src.slice(begin,end));
const now = Date.parse('2030-01-02T08:00:00+08:00');
const pending = {status:'claimed',finalReview:'pending',claimedAt:now-1000};
const approved = {...pending,finalReview:'approved'};
const revoked = {...pending,status:'revoked',finalReview:'revoked'};
function overview(t,rows) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),'qfr-read-'));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const open = () => createGrowthLedger({dataDir,lic:{},launched:true});
  const initial = structuredClone(open()._store());
  rows.forEach((r,i) => {
    const username = 'synthetic-member-'+i;
    initial.eligibility[username] = {username,eligibleAt:now-864000000,deadlineMs:now+1728000000,
      claimedAt:null,finalReview:null,...r};
  });
  initial.relations.one = {id:'one',status:'pending_review',invitee:'synthetic-invitee'};
  initial.cases.two = {id:'two',status:'pending',type:'correction'};
  const file = path.join(dataDir,'growth.json'), raw = JSON.stringify(initial);
  fs.writeFileSync(file,raw);
  const ledger = open();
  const receipt = read({method:'GET'},endpoint,ledger,{now:()=>now},(_,status,json)=>({status,json}),{});
  assert.equal(receipt.status,200);
  assert.equal(receipt.json.activity.state,'ended');
  assert.deepEqual(ledger._store(),initial);
  assert.equal(fs.readFileSync(file,'utf8'),raw);
  return receipt;
}
let browser;
after(async()=>{if(browser)await browser.close();});
async function fixture(t,receipt){
  if(!browser) browser = await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined});
  const p = await browser.newPage({viewport:{width:320,height:620},serviceWorkers:'block'});
  const f = {p,receipt,reads:0,errors:[],box:p.locator('#growthAdmin'),refresh:p.locator('#growthRefresh')};
  p.setDefaultTimeout(4000);
  p.on('pageerror',e=>f.errors.push(e.message));
  t.after(async()=>{await p.close(); assert.deepEqual(f.errors,[]);});
  await p.route('**/*',r=>{
    const req=r.request(),u=new URL(req.url());
    if(u.origin!=='https://fixture.invalid'){f.errors.push(u.origin);return r.abort();}
    if(req.method()==='POST' && u.pathname==='/api/forum/sso-token')return r.fulfill({json:{ok:false}});
    if(req.method()!=='GET'){f.errors.push(req.method()+' '+u.pathname);return r.abort();}
    if(u.pathname==='/admin')return r.fulfill({contentType:'text/html; charset=utf-8',body:adminPageHtml()});
    if(u.pathname===endpoint){
      f.reads++;
      return typeof f.receipt==='function'?f.receipt(r):r.fulfill(f.receipt);
    }
    return r.fulfill({status:503,json:{ok:false}});
  });
  await p.goto('https://fixture.invalid/admin#growth');
  await p.waitForFunction(()=>!document.getElementById('growthAdmin').innerText.includes('正在加载'));
  return f;
}
async function settled(f){
  await f.p.waitForFunction(()=>document.getElementById('growthAdmin').getAttribute('aria-busy')!=='true');
  return f.box.innerText();
}
async function refresh(f,receipt){
  f.receipt=receipt;
  await f.refresh.click();
  return settled(f);
}
test('GET ledger at activity end: only claimed + pending is awaiting final review; do not expose accounts',async t=>{
  const f=await fixture(t,overview(t,[pending,approved,revoked,{status:'eligible'},
    {status:'expired'},{...revoked,status:'eligible-extended'},pending]));
  const body=await settled(f);
  assert.match(body,/关系待审 1.*售后待处理 1.*永久 Pro 待终审 2/s);
  assert.match(body,/资格登记 7.*终审已通过 1.*已撤销 1.*其他登记 3/s);
  assert.doesNotMatch(body,/synthetic-|当前可领取/);
  assert.equal(await f.box.locator('button').count(),0);
  assert.equal(f.reads,1);
});
test('zero pending does not erase the registration count, empty stays distinct and large text fits 320px',async t=>{
  const f=await fixture(t,overview(t,[approved,revoked]));
  assert.match(await settled(f),/永久 Pro 待终审 0.*资格登记 2/s);
  assert.match(await refresh(f,overview(t,[])),/永久 Pro 待终审 0.*资格登记 0/s);
  await f.p.addStyleTag({content:'[data-view="growth"] *{font-size:23px!important}'});
  assert.ok(await f.refresh.evaluate(b=>b.offsetHeight>=44 && document.documentElement.scrollWidth<=innerWidth));
  assert.equal(await f.p.locator('#growthReadState').getAttribute('role'),'status');
  assert.equal(f.reads,2);
});
test('unknown, conflicting, duplicate and incomplete rows never produce a trusted zero or partial tally',async t=>{
  const ok=overview(t,[pending]);
  const f=await fixture(t,ok);
  assert.match(await settled(f),/永久 Pro 待终审 1/);
  const [row]=ok.json.eligibility;
  for(const bad of [null,{...row,username:' '},{...row,username:'second',status:'new_state'},
    {...row,username:'second',finalReview:'approved',claimedAt:null},
    {...row,username:'second',finalReview:null},{...row,username:'second',status:'eligible'},row]){
    const body=await refresh(f,{json:{...ok.json,eligibility:[row,bad]}});
    assert.match(body,/永久 Pro 待终审 未确认/);
    assert.match(body,/关系待审 1.*售后待处理 1/s);
    assert.doesNotMatch(body,/永久 Pro 待终审 \d|资格登记 \d|synthetic-/);
  }
  assert.match(await refresh(f,ok),/永久 Pro 待终审 1/);
});
test('failed reads clear prior counts; retry uses the same read-only endpoint',async t=>{
  const ok=overview(t,[pending]);
  const f=await fixture(t,ok);
  assert.match(await settled(f),/永久 Pro 待终审 1/);
  for(const bad of [{status:503,json:ok.json},{status:206,json:ok.json},{json:{...ok.json,ok:'true'}},
    {json:{...ok.json,eligibility:null}},{body:'broken'},r=>r.abort()]){
    const body=await refresh(f,bad);
    assert.match(body,/重新加载/);
    assert.doesNotMatch(body,/待终审 \d|资格登记 \d|暂无官方邀请码/);
    f.receipt=ok;
    await f.box.getByRole('button',{name:'重新加载'}).press('Enter');
    assert.match(await settled(f),/永久 Pro 待终审 1/);
    assert.ok(await f.refresh.evaluate(b=>b===document.activeElement));
  }
});
test('pagehide and a late old response cannot undo a restored overview or leak stale counts',async t=>{
  const old=overview(t,[pending]),latest=overview(t,[approved]);
  const f=await fixture(t,old);
  assert.match(await settled(f),/永久 Pro 待终审 1/);
  let deliver;
  const waiting=new Promise(resolve=>{deliver=resolve;});
  f.receipt=r=>deliver(r);
  await f.refresh.click();
  const held=await waiting;
  assert.equal(await f.box.getAttribute('aria-busy'),'true');
  assert.doesNotMatch(await f.box.innerText(),/待终审 \d/);
  await f.p.evaluate(()=>dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  f.receipt=latest;
  await f.p.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  assert.match(await settled(f),/永久 Pro 待终审 0.*终审已通过 1/s);
  await held.fulfill(old).catch(()=>{});
  await f.p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.match(await settled(f),/永久 Pro 待终审 0.*终审已通过 1/s);
  assert.equal(f.reads,3);
});

test('timeout covers the response body; late data does not undo retry',async t=>{
  const ok=overview(t,[pending]);
  const f=await fixture(t,ok);
  assert.match(await settled(f),/永久 Pro 待终审 1/);
  await f.p.evaluate(endpoint=>{
    const original=window.fetch;
    window.fetch=function(url,options){
      if(url!==endpoint)return original(url,options);
      window.fetch=original;
      return Promise.resolve({status:200,redirected:false,json:()=>new Promise(resolve=>{window.finishOld=resolve;})});
    };
    window.API_TIMEOUT_MS=75;
  },endpoint);
  await f.refresh.click();
  assert.match(await settled(f),/重新加载/);
  await f.p.evaluate(()=>{window.API_TIMEOUT_MS=30000;});
  f.receipt=overview(t,[approved]);
  await f.box.getByRole('button',{name:'重新加载'}).click();
  assert.match(await settled(f),/永久 Pro 待终审 0/);
  await f.p.evaluate(data=>window.finishOld(data),ok.json);
  assert.match(await settled(f),/永久 Pro 待终审 0.*终审已通过 1/s);
});
