'use strict';
// Standalone admin template with local read-only fixtures. No token or service operations.
const {test,after} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {adminPageHtml} = require('./page');
const counts={order:0,appeal:0,rebind:0,device_review:0,forum:0,support:0,profile_mod:0,growth:0,owner_notice:0};
const record={id:1,type:'appeal',refId:'fixture-case',status:'done',handledAt:1770000000000,handledBy:null,result:'approved'};
const snapshot=rows=>({ok:true,counts,token:{status:'none',createdAt:null,lastUsedAt:null},recentDone:rows});
let browser;
after(async()=>{ if(browser) await browser.close(); });
async function fixture(t,reply){
  if(!browser) browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined});
  const p=await browser.newPage({viewport:{width:420,height:740},serviceWorkers:'block'});
  const f={p,reply,reads:0,issues:[],box:p.locator('#assistantApi')};
  p.setDefaultTimeout(2400);
  p.on('pageerror',e=>f.issues.push(e.message));
  t.after(async()=>{await p.close(); assert.deepEqual(f.issues,[]);});
  await p.route('**/*',r=>{
    const req=r.request(),u=new URL(req.url());
    if(u.origin!=='https://fixture.invalid'){f.issues.push(u.origin);return r.abort();}
    if(req.method()==='POST'&&u.pathname==='/api/forum/sso-token') return r.fulfill({json:{ok:false}});
    if(req.method()!=='GET'){f.issues.push(req.method()+' '+u.pathname);return r.abort();}
    if(u.pathname==='/admin') return r.fulfill({contentType:'text/html; charset=utf-8',body:adminPageHtml()});
    if(u.pathname==='/admin/api/assistant') {
      f.reads++;
      return typeof f.reply==='function'?f.reply(r,f.reads):r.fulfill({json:f.reply});
    }
    return r.fulfill({status:503,json:{ok:false}});
  });
  await p.goto('https://fixture.invalid/admin#api');
  return f;
}
async function shown(p,text) {
  await p.waitForFunction(t=>document.getElementById('assistantApi').innerText.includes(t),text);
}
test('only a confirmed empty array produces the empty-history notice',async t=>{
  const f=await fixture(t,snapshot([]));
  await shown(f.p,'暂无已处理记录');
  assert.equal(await f.box.getByRole('heading',{name:'最近已处理'}).count(),1);
  assert.equal(f.reads,1);
});
test('a mixed invalid history never shows a partial done list; a keyboard retry restores focus',async t=>{
  const f=await fixture(t,snapshot([record,{...record,id:2,status:'pending',refId:'do-not-list'}]));
  await shown(f.p,'最近已处理记录尚未确认');
  assert.doesNotMatch(await f.box.innerText(),/fixture-case|do-not-list|暂无已处理记录/);
  assert.match(await f.box.innerText(),/待处理计数/);
  f.reply=snapshot([record]);
  await f.box.getByRole('button',{name:'重新加载'}).focus();
  await f.p.keyboard.press('Enter');
  await shown(f.p,'fixture-case');
  assert.equal(await f.p.evaluate(()=>document.activeElement.id),'assistantHistoryHeading');
  assert.equal(f.reads,2);
});
test('missing, duplicate and undated history remain unconfirmed without clearing valid counts',async t=>{
  const f=await fixture(t,snapshot(undefined));
  await shown(f.p,'最近已处理记录尚未确认');
  for(const rows of [[record,record],[{...record,handledAt:null}],[null]]) {
    f.reply=snapshot(rows);
    await f.p.evaluate(()=>loadAssistantApi());
    assert.match(await f.box.innerText(),/最近已处理记录尚未确认/);
    assert.match(await f.box.innerText(),/待处理计数/);
    assert.doesNotMatch(await f.box.innerText(),/fixture-case/);
  }
  assert.equal(f.reads,4);
});
test('late success cannot restore stale completed records or token status after a later read',async t=>{
  let old;
  const f=await fixture(t,(r,n)=>{
    if(n===1) return new Promise(resolve=>{old=()=>resolve(r.fulfill({json:{...snapshot([record]),token:{status:'active'}}}));});
    return r.fulfill({json:snapshot([{...record,refId:'newest-case'}])});
  });
  await f.p.waitForFunction(()=>document.getElementById('assistantApi').textContent.includes('正在'));
  for(let i=0;!old&&i<20;i++) await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(typeof old,'function');
  await f.p.evaluate(()=>loadAssistantApi());
  await shown(f.p,'newest-case');
  const response=f.p.waitForResponse(r=>r.url().endsWith('/api/assistant'));
  await old();
  await (await response).finished();
  await f.p.evaluate(()=>new Promise(requestAnimationFrame));
  assert.match(await f.box.innerText(),/newest-case/);
  assert.doesNotMatch(await f.box.innerText(),/fixture-case|已启用/);
  assert.equal(f.reads,2);
});
