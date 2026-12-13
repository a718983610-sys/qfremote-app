'use strict';
// node --test server/ext/test-b16-welfare-ui.cjs
// Render the actual extension page using Playwright from server/webapp/tests.
// No server, accounts or live mutations: intercept reads and test-only check-in receipts.
const {test,before,after} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {welfarePageHtml} = require('./license-pages');
const summary = {balance:0,todayGranted:0,todayCap:10,checkinDone:false};
const signed = {balance:1,todayGranted:1,todayCap:10,checkinDone:true};
const spend = {kind:'spend',at:Date.UTC(2026,11,13,17),delta:-200,note:'福利 & 兑换'};
const receipt = (s=summary,records=[])=>({json:{ok:true,balance:s.balance,summary:s,records}});
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM || undefined});});
after(async()=>{if(browser)await browser.close();});
async function open(t,response=receipt()) {
  const page=await browser.newPage({viewport:{width:320,height:740},serviceWorkers:'block'});
  const f={page,response,reads:0,posts:0,ack:{json:{ok:false}}}, errors=[];
  page.setDefaultTimeout(3000);
  page.on('pageerror',e=>errors.push(e.message));
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url()), p=url.pathname;
    if(url.origin==='https://fixture.invalid'){
      if(req.method()==='GET' && p==='/points/welfare')return route.fulfill({contentType:'text/html; charset=utf-8',body:welfarePageHtml()});
      if(req.method()==='GET' && p==='/points/api/welfare'){
        f.reads++;
        return typeof f.response==='function'?f.response(route):route.fulfill(f.response);
      }
      if(req.method()==='POST' && p==='/points/api/checkin' && req.postData()==='{}'){
        f.posts++;
        return typeof f.ack==='function'?f.ack(route):route.fulfill(f.ack);
      }
    }
    errors.push(req.method()+' '+p);return route.abort();
  });
  await page.goto('https://fixture.invalid/points/welfare');
  await settle(page);
  return f;
}
async function settle(page){
  await page.waitForFunction(()=>document.getElementById('records').getAttribute('aria-busy')!=='true');
}
async function refresh(f,response){
  f.response=response;
  await f.page.locator('#pointsRefresh').click();
  await settle(f.page);
}
const text=(page,id)=>page.locator('#'+id).textContent();
test('HTTP failures, malformed snapshots and invalid rows cannot claim zero, empty history or unclaimed check-in',async t=>{
  const f=await open(t,{status:503,...receipt()}),p=f.page;
  assert.doesNotMatch(await text(p,'records'),/暂无兑换/);
  for(const r of [
    {status:206,...receipt()},{status:503,...receipt()},{body:'not JSON'},route=>route.abort(),
    {json:{ok:'true',balance:0,summary,records:[]}},{json:{ok:true,balance:0,records:[]}},
    {json:{ok:true,balance:10,summary,records:[]}},receipt({...summary,checkinDone:null}),
    receipt({...summary,balance:'0'}),receipt({...summary,todayGranted:11}),receipt({...summary,todayCap:0}),
    receipt({...summary,checkinDone:true}),receipt(summary,null),receipt(summary,[null]),
    receipt(summary,[{...spend,delta:0}]),receipt(summary,[{...spend,at:null}]),receipt(summary,[{...spend,welfareState:'done'}])
  ]){
    await refresh(f,r);
    for(const field of ['bal','today','chk'])assert.equal(await text(p,field),'—');
    assert.match(await text(p,'pointsState'),/无法确认/);
    assert.match(await text(p,'records'),/未确认/);
    assert.equal(await p.locator('#chkBtn').isDisabled(),true);
  }
  await refresh(f,{status:401,json:{ok:false}});
  assert.match(await text(p,'pointsState'),/登录/);
  await refresh(f,receipt());
  assert.equal(await text(p,'bal'),'0 分');
  assert.equal(await text(p,'today'),'0 / 10 分');
  assert.equal(await text(p,'chk'),'未签到');
  assert.match(await text(p,'records'),/暂无兑换/);
  assert.equal(await p.locator('#chkBtn').isEnabled(),true);
  assert.equal(f.posts,0);
});
test('refund vs pending are distinct from a plain debit; long notes fit large text at 320px',async t=>{
  const f=await open(t,receipt(signed,[{...spend,welfareState:'refunded'},{...spend,welfareState:'pending'},{...spend,note:'样例&'+ 'Q'.repeat(120)}])),p=f.page;
  assert.match(await text(p,'records'),/原支出.*已退回.*待对账.*Q{120}/);
  assert.doesNotMatch(await text(p,'records'),/已发放|已生效|到账成功/);
  assert.equal(await p.locator('#chkBtn').isDisabled(),true);
  await p.addStyleTag({content:'body *{font-size:22px!important}'});
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal(await p.locator('button').evaluateAll(all=>all.every(b=>b.offsetHeight>=44)),true);
  assert.equal(await p.locator('[data-redeem]').count(),3);
  assert.equal(await p.getByRole('button',{name:'待开放'}).isDisabled(),true);
  assert.deepEqual([f.reads,f.posts],[1,0]);
});
test('a failing refresh clears old values; restored page rejects late old reads',async t=>{
  const f=await open(t,receipt(signed,[spend])),p=f.page;
  let capture;
  const waiting=new Promise(resolve=>{capture=resolve;});
  f.response=route=>capture(route);
  await p.locator('#pointsRefresh').click();
  const early=await waiting;
  assert.equal(await text(p,'bal'),'—');
  assert.doesNotMatch(await text(p,'records'),/福利 & 兑换/);
  assert.equal(await p.locator('#chkBtn').isDisabled(),true);
  f.response=receipt();
  await p.evaluate(()=>{
    dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
    dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  });
  await settle(p);
  await early.fulfill(receipt(signed,[spend]));
  await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await text(p,'bal'),'0 分');
  assert.match(await text(p,'records'),/暂无兑换/);
  await refresh(f,{status:503,json:{ok:false}});
  assert.equal(await text(p,'bal'),'—');
  assert.deepEqual([f.reads,f.posts],[4,0]);
});
test('a missing or contradictory check-in receipt is never +1; no automatic resubmission',async t=>{
  const f=await open(t),p=f.page;
  const ok={json:{ok:true,balance:1,earn:signed}};
  const cases=[{status:503,...ok},{json:{ok:true}},{json:{ok:true,balance:2,earn:signed}},{json:{ok:'true',balance:1,earn:signed}},route=>route.abort()];
  for(const ack of cases){
    f.ack=ack;
    await p.locator('#chkBtn').click();
    await settle(p);
    assert.match(await text(p,'out'),/未确认/);
    assert.doesNotMatch(await text(p,'out'),/成功/);
  }
  f.ack=ok; f.response=receipt(signed);
  await p.evaluate(()=>{const b=document.getElementById('chkBtn'); b.click(); b.click();});
  await settle(p);
  assert.match(await text(p,'out'),/签到成功/);
  assert.equal(await text(p,'bal'),'1 分');
  assert.equal(await text(p,'chk'),'已签到');
  assert.equal(await p.locator('#chkBtn').isDisabled(),true);
  assert.deepEqual([f.reads,f.posts],[cases.length+2,cases.length+1]);
});
test('read deadline ends loading and allows manual retry; no timer-based writes',async t=>{
  const f=await open(t),p=f.page;
  await p.clock.install();
  let capture;
  const held=new Promise(resolve=>{capture=resolve;});
  f.response=route=>capture(route);
  await p.locator('#pointsRefresh').click();
  const slow=await held;
  await p.clock.fastForward(31000);
  await settle(p);
  assert.match(await text(p,'pointsState'),/无法确认/);
  await refresh(f,receipt(signed));
  await slow.abort();
  assert.equal(await text(p,'bal'),'1 分');
  assert.deepEqual([f.reads,f.posts],[3,0]);
});
