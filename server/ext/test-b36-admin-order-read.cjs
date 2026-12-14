'use strict';
// The real admin template, read-only fixture orders, no review action or payment.
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {adminPageHtml}=require('./page');
let browser;
after(async()=>{if(browser)await browser.close();});
const order={id:'fixture-one',status:'reviewing',statusText:'审核中',amount:9.9,stage:1,createdAt:1770000000000,method:'wechat'};
const read=orders=>({ok:true,enabled:true,orders});
async function fixture(t,reply) {
  if(!browser)browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined});
  const p=await browser.newPage({viewport:{width:420,height:760},serviceWorkers:'block'});
  const f={p,reply,reads:0,issues:[],box:p.locator('#payOrders'),count:p.locator('#cnt-orders')};
  p.setDefaultTimeout(2100);
  p.on('pageerror',e=>f.issues.push(e.message));
  t.after(async()=>{await p.close();assert.deepEqual(f.issues,[]);});
  await p.route('**/*',r=>{
    const q=r.request(),u=new URL(q.url());
    if(u.origin!=='https://fixture.invalid'){f.issues.push(u.origin);return r.abort();}
    if(q.method()==='POST'&&u.pathname==='/api/forum/sso-token')return r.fulfill({json:{ok:false}});
    if(q.method()!=='GET'){f.issues.push(q.method()+' '+u.pathname);return r.abort();}
    if(u.pathname==='/admin')return r.fulfill({contentType:'text/html; charset=utf-8',body:adminPageHtml()});
    if(u.pathname==='/admin/api/orders'){
      f.reads++;
      return typeof f.reply==='function'?f.reply(r,f.reads):r.fulfill({json:f.reply});
    }
    return r.fulfill({status:503,json:{ok:false}});
  });
  await p.goto('https://fixture.invalid/admin#orders');
  return f;
}
async function visible(f,text){
  await f.p.waitForFunction(value=>document.getElementById('payOrders').innerText.includes(value),text);
}
test('an ambiguous queue never renders a partial set of review actions; keyboard retry restores focus',async t=>{
  const f=await fixture(t,read([order,{...order}]));
  await visible(f,'订单列表尚未确认');
  assert.equal(await f.box.locator('[data-po-act]').count(),0);
  assert.doesNotMatch(await f.box.innerText(),/暂无待处理订单/);
  f.reply=read([order]);
  const retry=f.box.getByRole('button',{name:'重新加载'});
  await retry.focus();await f.p.keyboard.press('Enter');
  await visible(f,'fixture-one');
  assert.equal(await f.p.evaluate(()=>document.activeElement.id),'payOrdersReadState');
  assert.match(await f.box.innerText(),/9\.9 元/);
  assert.equal(await f.count.textContent(),'1');
});
test('unknown states, missing identity or unknown review amount cannot appear actionable',async t=>{
  const f=await fixture(t,read([{...order,status:'new-unverified-state'}]));
  await visible(f,'订单列表尚未确认');
  for (const rows of [[{...order,id:' '}],[{...order,amount:'9.9'}],[{...order,amount:null}],null]){
    f.reply=read(rows);await f.p.evaluate(()=>loadPayOrders());
    assert.match(await f.box.innerText(),/订单列表尚未确认/);
    assert.equal(await f.box.locator('[data-po-act]').count(),0);
    assert.equal(await f.count.textContent(),'');
  }
  f.reply=read([]);await f.p.evaluate(()=>loadPayOrders());
  assert.match(await f.box.innerText(),/暂无待处理订单/);
});
test('the newest read owns the visible queue and in-progress refresh hides old actions',async t=>{
  let release;
  const f=await fixture(t,(r,n)=>{
    if(n===1)return r.fulfill({json:read([order])});
    if(n===2)return new Promise(resolve=>{release=()=>resolve(r.fulfill({json:read([{...order,id:'discarded-late'}])}));});
    return r.fulfill({json:read([{...order,id:'newest-case',stage:2}])});
  });
  await visible(f,'fixture-one');
  await f.p.evaluate(()=>{loadPayOrders();});
  await visible(f,'正在读取付款订单');
  assert.equal(await f.box.locator('[data-po-act]').count(),0);
  assert.equal(await f.count.textContent(),'');
  await f.p.evaluate(()=>loadPayOrders());
  await visible(f,'newest-case');
  assert.equal(typeof release,'function');
  const response=f.p.waitForResponse(r=>r.url().endsWith('/admin/api/orders'));
  await release();
  await (await response).finished();
  await f.p.evaluate(()=>new Promise(requestAnimationFrame));
  assert.match(await f.box.innerText(),/newest-case/);
  assert.doesNotMatch(await f.box.innerText(),/discarded-late/);
  assert.equal(f.reads,3);
});
