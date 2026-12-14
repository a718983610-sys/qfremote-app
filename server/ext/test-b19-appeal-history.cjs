'use strict';
// node --test server/ext/test-b19-appeal-history.cjs
// GET and the actual /admin document only. All requests use synthetic fixtures.
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {adminPageHtml}=require('./page');
const endpoint='/admin/api/appeals', split=endpoint+'?history=split';
const src=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
const start=src.indexOf("if (req.method === 'GET' && p === '/admin/api/appeals'");
const legacy=src.indexOf("if (req.method === 'GET' && p === '/admin/api/appeals')");
const end=src.indexOf('\n      }',legacy);
assert.ok(start>0 && legacy>=start && end>legacy);
const handler=new Function('req','p','u','res','fs','APPEALS_FILE','sendJson',src.slice(start,end+8));
function get(rows, url=split, method='GET'){
  const u=new URL(url,'https://fixture.invalid');
  let reads=0;
  const result=handler({method,url},u.pathname,u,{},{
    readFileSync(file){
      reads++;
      assert.equal(file,'fixture');
      if(rows instanceof Error)throw rows;
      return Array.isArray(rows)?JSON.stringify({appeals:rows}):rows;
    }
  },'fixture',(_,status,json)=>({status,json}));
  assert.equal(reads,method==='GET'?1:0);
  return result;
}
const row=(id,extra={})=>({id:'id'+id,username:'sample'+id,status:'approved',
  createdAt:1700000000000+id,decidedAt:new Date(1710000000000+id).toISOString(),...extra});
const rebind=(id,extra={})=>row(id,{type:'rebind',reasonCode:'REBIND',platform:'pc',channel:'web',
  oldDeviceCode:'a'.repeat(64),newDeviceCodeHash:'b'.repeat(64),...extra});
const pending={status:'pending',decidedAt:null};
const entries=[rebind(1,{extra:'hidden',rebindExec:{detail:'hidden'}}),row(2,{decidedAt:'2026-12-12T15:04:10.007Z'}),
  ...Array.from({length:24},(_,i)=>row(i+3)), row(27,pending),rebind(28,pending)];

test('recent decisions survive older filing dates and 20+ cases in the other tab; SPA sample is unchanged',()=>{
  const original=get(entries,endpoint).json;
  assert.deepEqual(Object.keys(original).sort(),['ok','pending','recent']);
  assert.equal(original.recent.length,20);
  assert.ok(original.recent.every(r=>!r.type && r.id!=='id2'));
  const {status,json}=get(entries);
  assert.equal(status,200);
  assert.deepEqual(json.history,{login:{pending:1,closed:25},rebind:{pending:1,closed:1}});
  assert.deepEqual(json.pending.map(r=>r.id),['id28','id27']);
  assert.equal(json.recent.length,21);
  const login=json.recent.filter(r=>r.type!=='rebind'), change=json.recent.filter(r=>r.type==='rebind');
  assert.deepEqual(login.slice(0,2).map(r=>r.id),['id2','id26']);
  assert.deepEqual(change.map(r=>r.id),['id1']);
  assert.equal(change[0].oldDeviceCode,'a'.repeat(12));
  assert.doesNotMatch(JSON.stringify(json),/a{13}|b{13}|hidden/);
  assert.equal(get(entries,split,'POST'),undefined);
});
test('all pending and each latest 20 are independent; distinguish empty, completed and undated legacy decisions',()=>{
  const rows=Array.from({length:25},(_,i)=>[row(i,pending),rebind(30+i),row(60+i)]).flat();
  const out=get(rows).json;
  assert.equal(out.pending.length,25);
  assert.equal(out.recent.length,40);
  assert.deepEqual(out.history,{login:{pending:25,closed:25},rebind:{pending:0,closed:25}});
  const legacy=get([row(1,{status:'done',doneAt:1740000000000,decidedAt:null}),
    row(2,{id:undefined,decidedAt:null}),row(3,{decidedAt:1730000000000})]).json;
  assert.deepEqual(legacy.recent.map(r=>r.username),['sample1','sample3','sample2']);
  assert.deepEqual(get([]).json.history,{login:{pending:0,closed:0},rebind:{pending:0,closed:0}});
});
test('uncertain history must not return empty, partial or misleading cross-tab results',()=>{
  for(const value of [new Error('private-fixture'),'{','{}','{"appeals":{}}',[null],...[row(70,{username:''}),
    row(71,{createdAt:'invalid'}),row(72,{decidedAt:'bad'}),row(73,{status:'unknown'}),row(74,{reasonCode:'REBIND'}),
    rebind(75,{platform:'foo'}),rebind(76,{id:''}),rebind(77,{reasonCode:''}),row(2)].map(r=>[r,...entries])]){
    const {status,json}=get(value);
    assert.equal(status,503);
    assert.equal(json.ok,false);
    assert.equal(json.code,'APPEALS_UNAVAILABLE');
    assert.ok(!('pending' in json || 'recent' in json || 'history' in json));
    assert.doesNotMatch(JSON.stringify(json),/private-fixture|sample/);
  }
});

let browser;
after(async()=>{if(browser)await browser.close();});
async function open(t,rows=entries){
  if(!browser)browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined});
  const p=await browser.newPage({viewport:{width:320,height:775},serviceWorkers:'block'});
  const f={p,rows,reads:[],errors:[]};
  p.setDefaultTimeout(12000);
  p.on('pageerror',e=>f.errors.push(e.message));
  t.after(async()=>{await p.close();assert.deepEqual(f.errors,[]);});
  await p.route('**/*',async r=>{
    const req=r.request(),u=new URL(req.url());
    if(u.origin!=='https://fixture.invalid'){f.errors.push(u.origin);return r.abort();}
    if(req.method()==='POST' && u.pathname==='/api/forum/sso-token')return r.fulfill({json:{ok:false}});
    if(req.method()!=='GET'){f.errors.push(req.method()+' '+u.pathname);return r.abort();}
    if(u.pathname==='/admin')return r.fulfill({contentType:'text/html; charset=utf-8',body:adminPageHtml()});
    if(u.pathname===endpoint){
      f.reads.push(u.search);
      return typeof f.reply==='function'?f.reply(r):r.fulfill(f.reply || get(f.rows,u.href));
    }
    return r.fulfill({status:503,json:{ok:false}});
  });
  await p.goto('https://fixture.invalid/admin#rebind');
  await settle(p);
  return f;
}
async function settle(p){
  await p.waitForFunction(()=>['appeals','appeals-done','rebind-list','rebind-done'].every(id=>{
    const box=document.getElementById(id);
    return box.getAttribute('aria-busy')!=='true' && !box.textContent.includes('正在加载');
  }));
}
async function refresh(f,reply){
  f.reply=reply;
  await f.p.locator('#rebindRefresh').click();
  await settle(f.p);
}
const text=(p,id)=>p.locator('#'+id).textContent();
test('/admin#rebind and #appeals expose only their own latest decisions, labelled times, and exact totals',async t=>{
  const f=await open(t),p=f.p;
  assert.match(await text(p,'rebind-done'),/sample1\b/);
  assert.deepEqual(f.reads,['?history=split']);
  assert.match(await text(p,'rebind-done'),/已处理 1 条.*处理时间/);
  assert.match(await text(p,'appeals-done'),/已处理 25 条.*显示 20 条.*sample2\b.*sample26\b/);
  assert.equal(await text(p,'cnt-appeals'),'1');
  assert.equal(await text(p,'cnt-rebind'),'1');
  assert.equal(await p.locator('#rebind-done [data-appeal-override]').count(),1);
  assert.equal(await p.locator('#appeals [data-appeal-act]').count(),2);
  await p.addStyleTag({content:'[data-view="appeals"] *,[data-view="rebind"] *{font-size:22px!important}'});
  for(const tab of ['rebind','appeals']){
    await p.locator('[data-nav="'+tab+'"]').click();
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.ok(await p.locator('[data-view="'+tab+'"] button').evaluateAll(bs=>bs.every(b=>b.offsetHeight>=44)));
  }
  f.reply=get([row(1,{status:'done',doneAt:1740000000000,decidedAt:null}),row(2,{decidedAt:null})]);
  await p.locator('#appealsRefresh').click();
  await settle(p);
  assert.match(await text(p,'appeals-done'),/完成时间.*处理时间未记录/);
  assert.match(await text(p,'rebind-done'),/没有已处理/);
});
test('missing split counts, partial, failed and malformed reads clear all actions and allow direct rebind retry',async t=>{
  const f=await open(t),p=f.p, good=get(entries).json;
  for(const reply of [get(entries,endpoint),{status:206,json:good},{status:503,json:good},{body:'bad'},r=>r.abort(),
    {json:{...good,ok:'true'}},{json:{ok:false,msg:'没有待审'}},{json:{...good,history:null}},{json:{...good,recent:good.recent.slice(1)}},
    {json:{...good,pending:[]}},{json:{...good,pending:[good.pending[0],good.pending[0]]}},
    {json:{...good,pending:[{...good.pending[0],platform:'?'},good.pending[1]]}},
    {json:{...good,recent:[{...good.recent[0],status:'pending'},...good.recent.slice(1)]}}]){
    await refresh(f,reply);
    for(const id of ['appeals','appeals-done','rebind-list','rebind-done']){
      assert.match(await text(p,id),/未确认|无法确认|数据格式不正确，请重新加载/);
      assert.doesNotMatch(await text(p,id),/sample|没有待审|没有已处理/);
    }
    assert.equal(await p.locator('[data-appeal-act],[data-appeal-override]').count(),0);
    for(const id of ['cnt-appeals','cnt-rebind'])assert.equal(await text(p,id),'');
  }
  await refresh(f,get([]));
  assert.match(await text(p,'rebind-list'),/没有待审/);
  assert.match(await text(p,'appeals'),/没有待审/);
});
test('late responses, history restores and body timeouts never revive an obsolete queue',async t=>{
  const f=await open(t),p=f.p;
  for(const late of [get(entries),{status:503,json:{ok:false}}]){
    let capture;
    const waiting=new Promise(resolve=>{capture=resolve;});
    f.reply=r=>capture(r);
    await p.evaluate(()=>{window.early=loadAppeals();});
    const request=await waiting;
    assert.equal(await p.locator('[data-appeal-act],[data-appeal-override]').count(),0);
    assert.equal(await text(p,'cnt-rebind'),'');
    assert.equal(await p.locator('#rebindRefresh').isDisabled(),true);
    f.reply=get([rebind(31,pending),rebind(32,pending)]);
    await p.evaluate(()=>{
      dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    });
    await settle(p);
    await request.fulfill(late);
    await p.evaluate(()=>window.early);
    assert.equal(await text(p,'cnt-rebind'),'2');
    assert.match(await text(p,'rebind-list'),/sample32.*sample31/);
  }
  await p.evaluate(async()=>{
    const original=window.fetch,old=window.API_TIMEOUT_MS;
    try{
      window.API_TIMEOUT_MS=35;
      window.fetch=async()=>({status:200,redirected:false,json:()=>new Promise(()=>{})});
      await loadAppeals();
    }finally{window.fetch=original;window.API_TIMEOUT_MS=old;}
  });
  assert.match(await text(p,'rebind-list'),/超时/);
  await refresh(f,get(entries));
  assert.equal(await text(p,'cnt-rebind'),'1');
});
