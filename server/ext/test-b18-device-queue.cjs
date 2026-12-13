'use strict';
// node --test server/ext/test-b18-device-queue.cjs
// Run the existing read route against synthetic state and the actual /admin
// document in Chromium. No service, account, device or decision endpoint.
const {test,after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {chromium} = require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {adminPageHtml} = require('./page');
const endpoint = '/admin/api/license/overview';
const source = fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
const start = source.indexOf("if (req.method === 'GET' && p === '/admin/api/license/overview') {");
const end = source.indexOf('\n      }',start);
assert.ok(start>0 && end>start);
const route = new Function('req','p','u','res','lic','licMaskKey','sendJson',source.slice(start,end+8));
function get(deviceReviews, url=endpoint+'?deviceQueue=1'){
  const st={keys:{},orders:{},bans:[],deviceReviews}, original=structuredClone(st);
  const reply=route({method:'GET'},endpoint,new URL(url,'https://fixture.invalid'),{},
    {state:()=>st,readConfig:()=>({})},()=>{throw Error('no keys')},(_,status,json)=>({status,json}));
  assert.deepEqual(st,original);
  return reply;
}
function review(i,pending=false){
  return {id:'row'+i,status:pending?'pending':'closed',decision:pending?null:'dismissed',
    createdAt:1600000000000+i,decidedAt:pending?null:1700000000000+i,
    escalated:!!pending,accounts:['alice'+i,'bob'+i],deviceHash:'a'.repeat(64),evidence:'private-fixture'};
}
const buried=[review(0,true),...Array.from({length:24},(_,i)=>review(i+1))];
test('the optional full queue rescues old pending entries; the SPA contract remains exactly the last 20',()=>{
  const old=get(buried,endpoint), detailed=get(buried);
  assert.equal(old.status,200);
  assert.deepEqual(old.json.deviceReviews,buried.slice(-20));
  assert.equal(old.json.deviceReviews.filter(r=>r.status==='pending').length,0);
  assert.ok(!Object.hasOwn(old.json,'deviceReviewQueue'));
  assert.deepEqual(detailed.json.deviceReviews,old.json.deviceReviews);
  assert.deepEqual(detailed.json.deviceReviewSummary,{pending:1,closed:24,shownClosed:20});
  const rows=detailed.json.deviceReviewQueue;
  assert.equal(rows.length,21);
  assert.equal(rows[0].id,'row0');
  assert.equal(rows[0].escalated,true);
  assert.equal(rows[0].deviceHashShort,'a'.repeat(12));
  assert.equal(rows[1].id,'row24');
  assert.equal(rows.at(-1).id,'row5');
  assert.doesNotMatch(JSON.stringify(rows),/private-fixture|a{13}/);
});
test('more than 20 pending, all pending and empty histories are distinguished',()=>{
  const rows=Array.from({length:37},(_,i)=>review(i,true));
  const result=get([review(90),...rows,review(91)]).json;
  assert.deepEqual(result.deviceReviewSummary,{pending:37,closed:2,shownClosed:2});
  assert.deepEqual(result.deviceReviewQueue.slice(0,37).map(x=>x.id),rows.map(x=>x.id));
  assert.deepEqual(get(rows).json.deviceReviewSummary,{pending:37,closed:0,shownClosed:0});
  assert.deepEqual(get([]).json.deviceReviewQueue,[]);
});
test('a malformed or contradictory older row cannot silently disappear behind the recent window',()=>{
  for(const bad of [null,{...review(41),id:''},{...review(45),status:'lost'},
    {...review(40,true),decision:'violation'},{...review(42),decision:null},{...review(43),deviceHash:''},
    {...review(44),accounts:[]},{...review(44),accounts:['a','a']},{...review(44),escalated:'false'},review(0,true)]) {
    const r=get([bad,...buried]);
    assert.equal(r.status,503);
    assert.equal(r.json.ok,false);
    assert.equal(r.json.code,'DEVICE_REVIEWS_UNAVAILABLE');
    assert.ok(!Object.hasOwn(r.json,'deviceReviewQueue'));
    assert.doesNotMatch(JSON.stringify(r.json),/alice|private-fixture/);
  }
});

let browser;
after(async()=>{if(browser)await browser.close();});
async function open(t,rows=buried){
  if(!browser)browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM || undefined});
  const page=await browser.newPage({viewport:{width:320,height:780},serviceWorkers:'block'});
  const f={page,rows,reads:[],errors:[]};
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>f.errors.push(e.message));
  t.after(async()=>{await page.close();assert.deepEqual(f.errors,[]);});
  await page.route('**/*',async r=>{
    const req=r.request(), u=new URL(req.url());
    if(u.origin!=='https://fixture.invalid'){f.errors.push(u.origin);return r.abort();}
    if(req.method()==='POST' && u.pathname==='/api/forum/sso-token')return r.fulfill({json:{ok:false}});
    if(req.method()!=='GET'){f.errors.push(req.method()+' '+u.pathname);return r.abort();}
    if(u.pathname==='/admin')return r.fulfill({contentType:'text/html; charset=utf-8',body:adminPageHtml()});
    if(u.pathname===endpoint){
      f.reads.push(u.search);
      return typeof f.response==='function'?f.response(r):r.fulfill(f.response || get(f.rows,u.href));
    }
    return r.fulfill({status:503,json:{ok:false}});
  });
  await page.goto('https://fixture.invalid/admin#devices');
  await settle(page);
  return f;
}
async function settle(p){
  await p.waitForFunction(()=>{
    const box=document.getElementById('lic-devices');
    return box.getAttribute('aria-busy')!=='true'&&!box.textContent.includes('正在加载');
  });
}
const body=p=>p.locator('#lic-devices').textContent();
const pill=p=>p.locator('#cnt-devices').textContent();
async function refresh(f,response){
  f.response=response;
  await f.page.locator('#deviceReviewRefresh').click();
  await settle(f.page);
}
test('actual /admin#devices shows the buried entry first, discloses the history limit and distinguishes confirmed empty',async t=>{
  const f=await open(t),p=f.page;
  assert.equal(await pill(p),'1');
  assert.deepEqual(f.reads,['?deviceQueue=1']);
  assert.match(await body(p),/待审 1 条.*已处理 24 条.*显示 20 条.*row0.*已标转站长.*row24/);
  assert.equal(await p.locator('#lic-devices [data-review-act="escalate"]').count(),1);
  assert.equal(await p.locator('#lic-devices [data-review-override]').count(),20);
  await p.addStyleTag({content:'[data-view="bans"] *{font-size:22px!important}'});
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.ok(await p.locator('[data-view="bans"] button').evaluateAll(bs=>bs.every(b=>b.offsetHeight>=44)));
  await refresh(f,get([]));
  assert.equal(await pill(p),'');
  assert.match(await body(p),/当前没有待审/);
  assert.equal(await p.locator('#lic-devices button').count(),0);
  await refresh(f,get([review(12)]));
  assert.match(await body(p),/待审 0 条.*已处理 1 条.*row12/);
});
test('legacy summary, broken counts, invalid rows and non-200 replies cannot leave actionable or stale rows',async t=>{
  const f=await open(t),p=f.page;
  const valid=get([review(1,true)]).json;
  const item=valid.deviceReviewQueue[0], summary=valid.deviceReviewSummary;
  for(const value of [
    get(buried,endpoint),{status:503,json:valid},{status:206,json:valid},{body:'broken'},r=>r.abort(),
    {json:{...valid,ok:'true'}},{json:{...valid,deviceReviewSummary:{...summary,pending:0}}},
    {json:{...valid,deviceReviewSummary:{...summary,closed:2}}},{json:{...valid,deviceReviewQueue:[]}},
    {json:{...valid,deviceReviewQueue:[{...item,id:' '}]}},{json:{...valid,deviceReviewQueue:[{...item,accounts:null}]}},
    {json:{...valid,deviceReviewQueue:[{...item,decision:'violation'}]}},
    {json:{...valid,deviceReviewQueue:[item,item],deviceReviewSummary:{...summary,pending:2}}}
  ]){
    await refresh(f,value);
    assert.equal(await pill(p),'');
    assert.match(await body(p),/无法确认|未确认/);
    assert.doesNotMatch(await body(p),/当前没有待审|row0/);
    assert.equal(await p.locator('#lic-devices [data-review-act],#lic-devices [data-review-override]').count(),0);
  }
  await refresh(f,get([review(10,true)]));
  assert.equal(await pill(p),'1');
});
test('earlier success and failure cannot overwrite a newer read or a page restored from history',async t=>{
  const f=await open(t),p=f.page;
  for(const late of [get(buried),{status:503,json:{ok:false}}]){
    let capture;
    const waiting=new Promise(resolve=>{capture=resolve;});
    f.response=r=>capture(r);
    await p.evaluate(()=>{window.early=loadLicense();});
    const request=await waiting;
    assert.equal(await pill(p),'');
    assert.doesNotMatch(await body(p),/row0/);
    assert.equal(await p.locator('#deviceReviewRefresh').isDisabled(),true);
    f.response=get([review(33,true),review(34,true)]);
    await p.evaluate(()=>{
      dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    });
    await settle(p);
    await request.fulfill(late);
    await p.evaluate(()=>window.early);
    assert.equal(await pill(p),'2');
    assert.match(await body(p),/row33.*row34/);
    assert.doesNotMatch(await body(p),/row0/);
  }
});
