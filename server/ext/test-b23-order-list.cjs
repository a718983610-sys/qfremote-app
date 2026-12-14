'use strict';
// node --test server/ext/test-b23-order-list.cjs
// Synthetic ledgers and browser-local GETs only. No payment or order operation.
const {test,after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {chromium} = require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {ordersPageHtml} = require('./license-pages');
const {createOrdersCore} = require('./orders-core');
const src = fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
const buyer='/license/api/pay/orders', admin='/admin/api/orders';
const now=Date.parse('2026-12-13T12:30:00Z');
function branch(route){
  const start=src.indexOf("if (req.method === 'GET' && p === '"+route+"') {");
  const end=src.indexOf('\n      }',start);
  assert.ok(start>0 && end>start);
  return new Function('req','p','res','payOrders','auth','now','sendJson',src.slice(start,end+8));
}
const routes=new Map([[buyer,branch(buyer)],[admin,branch(admin)]]);
const read=(core,route=buyer)=>routes.get(route)({method:'GET'},route,{},core,
  {user:'sample'},now,(_,status,json)=>({status,json}));
function order(id,more={}){
  return {id:'pay_'+id,seq:id,username:'sample',plan:'d30',planName:'30日套餐',amount:9.9,method:'wechat',
    createdAt:now-id*1000,payDeadline:now+900000-id*1000,status:'pending_pay',stage:null,
    submittedAt:null,orderNo:null,keyId:null,deletedByUser:false,...more};
}
function ledger(t,rows=[],broken=false){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'b23-orders-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'orders-pay.json');
  const data={seq:rows.length,orders:Object.fromEntries(rows.map(x=>[x.id,x])),orderNos:{},fakeDaily:{}};
  const bytes=broken==='parse'?'{':JSON.stringify(data);
  fs.writeFileSync(file,bytes);
  if(broken==='rollback')fs.writeFileSync(file+'.alive',JSON.stringify({v:2,seq:100,orders:100,orderNos:0}));
  const open=()=>createOrdersCore({dir,lic:{readConfig:()=>({shotPayEnabled:false})}});
  return {open,dir,bytes};
}
for(const bad of ['parse','rollback'])test('unhealthy '+bad+' ledger and restart are never empty or stale 200s',t=>{
  const {open,dir,bytes}=ledger(t,[order(1)],bad);
  for(let n=0;n<2;n++){
    const core=open();
    assert.equal(core.healthy(),false);
    for(const route of [buyer,admin]){
      const r=read(core,route);
      assert.equal(r.status,503);
      assert.equal(r.json.ok,false);
      assert.equal(r.json.code,'STORE_UNAVAILABLE');
      assert.ok(!('orders' in r.json || 'enabled' in r.json));
      assert.doesNotMatch(JSON.stringify(r),/sample|pay_1|orders-pay|corrupt/);
    }
  }
  const copy=fs.readdirSync(dir).find(f=>f.includes('.corrupt-'));
  assert.equal(fs.readFileSync(path.join(dir,copy),'utf8'),bytes);
});
test('healthy explicit empty and buyer-only snapshots preserve the original contracts',t=>{
  const empty=ledger(t).open();
  assert.deepEqual(read(empty),{status:200,json:{ok:true,orders:[]}});
  assert.deepEqual(read(empty,admin),{status:200,json:{ok:true,orders:[],enabled:false}});
  const core=ledger(t,[order(1),order(2,{username:'other'}),order(3,{deletedByUser:true,status:'cancelled'})]).open();
  assert.deepEqual(read(core).json.orders,core.listUser('sample',now));
  assert.deepEqual(read(core).json.orders.map(x=>x.id),['pay_1']);
  assert.equal(read(core,admin).json.orders.length,3);
});

let browser;
after(async()=>{if(browser)await browser.close();});
async function openPage(t,reply){
  if(!browser)browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined});
  const p=await browser.newPage({viewport:{width:320,height:780},serviceWorkers:'block'});
  const f={p,reply,errors:[],reads:0};
  p.setDefaultTimeout(10000);
  p.on('pageerror',e=>f.errors.push(e.message));
  t.after(async()=>{await p.close();assert.deepEqual(f.errors,[]);});
  await p.route('**/*',async r=>{
    const req=r.request(),url=new URL(req.url());
    if(url.origin!=='https://fixture.invalid'||req.method()!=='GET'){f.errors.push(req.method()+' '+url.pathname);return r.abort();}
    if(url.pathname==='/license/orders')return r.fulfill({contentType:'text/html; charset=utf-8',body:ordersPageHtml()});
    if(url.pathname===buyer){
      f.reads++;
      return typeof f.reply==='function'?f.reply(r):r.fulfill(f.reply);
    }
    f.errors.push(url.pathname);return r.abort();
  });
  await p.goto('https://fixture.invalid/license/orders');
  await settle(p);
  return f;
}
const settle=p=>p.waitForFunction(()=>{
  const box=document.getElementById('list');
  return box.getAttribute('aria-busy')!=='true' && !box.textContent.includes('正在加载');
});
async function refresh(f,reply){
  f.reply=reply;
  await f.p.locator('#orderRefresh').click();
  await settle(f.p);
}
const text=async p=>(await p.locator('.card').innerText()).split('\n').join(' ');
const actions=p=>p.locator('#list a,#list button').count();
test('/license/orders rejects non-200 empty bodies and accepts a later verified empty snapshot',async t=>{
  const empty=read(ledger(t).open());
  const f=await openPage(t,{...empty,status:503});
  assert.doesNotMatch(await text(f.p),/暂无订单/);
  assert.match(await text(f.p),/无法确认/);
  await refresh(f,empty);
  assert.match(await text(f.p),/暂无订单/);
  assert.equal(f.reads,2);
});
test('malformed method and inconsistent actions never masquerade as a valid channel or order',async t=>{
  const healthy=read(ledger(t,[order(1)]).open()),row=healthy.json.orders[0];
  const list=orders=>({json:{ok:true,orders}});
  const f=await openPage(t,list([{...row,method:'unknown'}]));
  assert.doesNotMatch(await text(f.p),/支付宝/);
  for(const reply of [list({}),list(null),list([null]),list([row,row]),list([{...row,canCancel:'false'}]),
    list([{...row,canDelete:true}]),list([{...row,stage:2}]),list([{...row,status:'completed'}]),list([{...row,statusText:'已完成'}]),
    list([{...row,remainingSec:-1}]),list([{...row,createdAt:null}]),list([{...row,amount:'9.9'}]),
    list([{...row,planName:' '}]),{json:{ok:'true',orders:[]}},{status:206,json:healthy.json},
    {body:'broken'},r=>r.abort(),{json:{ok:false,msg:'暂无订单。'}}]){
    await refresh(f,reply);
    assert.equal(await actions(f.p),0);
    assert.doesNotMatch(await text(f.p),/暂无订单|30日套餐|支付宝/);
    assert.match(await text(f.p),/无法确认/);
  }
  await refresh(f,healthy);
  assert.equal(await actions(f.p),2);
  assert.match(await text(f.p),/30日套餐.*微信.*待支付/);
});
test('healthy buyer statuses, recent-50 disclosure and large text remain usable without POSTs',async t=>{
  const core=ledger(t,[order(1),order(2,{method:'alipay',status:'cancelled'})]).open();
  const views=[...read(core).json.orders,core.view(order(3,{status:'reviewing',stage:1}),now),
    core.view(order(4,{status:'reviewing',stage:2,keyId:'fixture'}),now),
    core.view(order(5,{status:'completed'}),now),core.view(order(6,{status:'rejected'}),now)];
  const f=await openPage(t,{json:{ok:true,orders:views}}),p=f.p;
  assert.match(await text(p),/微信.*待支付.*支付宝.*已取消.*正在审核.*审核通过.*已完成.*审核未通过/);
  assert.equal(await p.locator('[data-del]').count(),3);
  assert.equal(await p.locator('[data-cancel]').count(),1);
  assert.equal(await p.locator('#list a').getAttribute('href'),'/purchase?order=pay_1');
  await p.addStyleTag({content:'.card *{font-size:22px!important}'});
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.ok(await p.locator('.card button,#list a').evaluateAll(bs=>bs.every(b=>b.offsetHeight>=44)));
  await refresh(f,read(ledger(t,Array.from({length:54},(_,i)=>order(i+1))).open()));
  assert.match(await text(p),/最近 50/);
});
test('late reads and history restoration cannot revive old rows or stale action buttons',async t=>{
  const good=read(ledger(t,[order(1)]).open()),empty=read(ledger(t).open());
  const f=await openPage(t,good),p=f.p;
  let capture;
  const hold=new Promise(resolve=>{capture=resolve;});
  f.reply=r=>capture(r);
  await p.evaluate(()=>{window.older=load();});
  const old=await hold;
  assert.equal(await actions(p),0);
  assert.equal(await p.locator('#orderRefresh').isDisabled(),true);
  f.reply=empty;
  await p.evaluate(()=>{
    dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
    dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  });
  await settle(p);
  await old.fulfill(good);
  await p.evaluate(()=>window.older);
  assert.equal(await actions(p),0);
  assert.match(await text(p),/暂无订单/);
  assert.equal(f.reads,3);
});
test('redirected replies and stalled JSON cannot leave actionable rows; retry is read-only',async t=>{
  const good=read(ledger(t,[order(1)]).open()),f=await openPage(t,good),p=f.p;
  for(const redirected of [true,false]){
    await p.evaluate(async ({redirected,body})=>{
      const oldFetch=window.fetch,oldTimer=window.setTimeout;
      try{
        window.fetch=async()=>({status:200,redirected,json:()=>redirected?Promise.resolve(body):new Promise(()=>{})});
        window.setTimeout=(cb,ms,...args)=>oldTimer(cb,ms===30000?20:ms,...args);
        await load();
      }finally{window.fetch=oldFetch;window.setTimeout=oldTimer;}
    },{redirected,body:good.json});
    assert.equal(await actions(p),0);
    assert.match(await text(p),redirected?/无法确认/:/超时/);
    await refresh(f,good);
    assert.equal(await actions(p),2);
  }
});
