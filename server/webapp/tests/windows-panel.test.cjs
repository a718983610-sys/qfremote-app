'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const {chromium} = require('playwright');
const root=path.resolve(__dirname,'../../../windows');
const main=fs.readFileSync(path.join(root,'main.js'),'utf8');
const heal=require(path.join(root,'agent-heal'));
const lock=require(path.join(root,'lock'));
let browser;
before(async()=>{
  browser=await chromium.launch({headless:true,executablePath:process.env.QF_CHROMIUM || undefined});
});
after(async()=>{if(browser)await browser.close();});

const current={id:'node//one',name:'fixture',owner:true,component:true,locked:false,revision:3,lockId:'lock-1'};
const configured={registration:'configured',files:true,ownerVerified:true,running:true,registered:true};
const missing={registration:'missing'};
async function panel(t,rows) {
  const page=await browser.newPage({viewport:{width:420,height:710}});
  const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  const url='http://127.0.0.1:17810/lock.html';
  await page.route('**/*',route=>route.request().url()===url
    ? route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:fs.readFileSync(path.join(root,'lock.html'))})
    : route.abort());
  page.setDefaultTimeout(4000);
  await page.addInitScript(rows=>{
    window.results=rows;
    window.calls={read:0,install:0,repair:0,issue:[],submit:[]};
    window.replies=[];
    window.timers=[];
    const delay=window.setTimeout.bind(window);
    const clear=window.clearTimeout.bind(window);
    window.setTimeout=(fn,ms,...rest)=>{
      if (![1500,3000,6000].includes(ms)) return delay(fn,ms,...rest);
      const id=100000+window.timers.length;
      window.timers.push({id,fn,ms,active:true});
      return id;
    };
    window.clearTimeout=id=>{
      const timer=window.timers.find(t=>t.id===id);
      if(timer) timer.active=false;
      else clear(id);
    };
    window.tick=async()=>{
      const timer=window.timers.find(t=>t.active);
      if(!timer) return false;
      timer.active=false;
      await timer.fn();
      return true;
    };
    window.qfLock={
      onTheme:()=>{},close:()=>{},openDevices:()=>{},goLogin:()=>{},
      devices:async()=>{
        const item=window.results[Math.min(window.calls.read++,window.results.length-1)];
        if(item.delay) return new Promise(done=>window.replies.push(()=>done(item)));
        return item;
      },
      installComponent:async()=>{
        window.calls.install++;
        if(window.failInstall)throw Error('fixture');
        return window.installResult || {ok:false,reason:'user-cancelled'};
      },
      repair:async()=>{window.calls.repair++;return {ok:false,message:'未检测到本机远程服务。'};},
      challenge:async(id,op,operationId)=>{
        window.calls.issue.push({id,op,operationId});
        const ch={ok:true,op,deviceId:id,challenge:'test-'+window.calls.issue.length,expiresAt:Date.now()+10000};
        if(window.holdChallenge)return new Promise(done=>window.replies.push(()=>done(ch)));
        return ch;
      },
      disable:async(id,payload)=>{
        window.calls.submit.push({id,payload});
        if(window.holdSubmit)return new Promise(done=>window.replies.push(()=>done({ok:true})));
        return window.submitResult || {ok:true};
      },
    };
  },rows);
  await page.goto(url);
  await page.waitForFunction(()=>window.calls.read>0);
  return page;
}

test('HTTP device metadata survives the legacy array API and rejects malformed replies',async t=>{
  let row={devices:[current],partial:true,pending:2};
  const server=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(row));});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const api=lock.createLockBridge(null,{base:'http://127.0.0.1:'+server.address().port+'/lock'});
  const response=await api.readDevices();
  assert.equal(response.partial,true);
  assert.equal(response.pending,2);
  assert.deepEqual(await api.listDevices(),response.devices);
  row={devices:[],pending:1};
  assert.equal((await api.readDevices()).partial,true);
  row={devices:[{...current,owner:'false'}]};
  assert.equal((await api.readDevices()).devices[0].owner,false);
  for (row of [{},{devices:'bad'},{devices:[{}]},{devices:[],pending:-1},{devices:[],partial:'no'}]) {
    await assert.rejects(api.readDevices(),{code:'INVALID_RESPONSE'});
  }
});

function handler(name,fixture) {
  const re=new RegExp("(?:trustedHandle|ipcMain\\.handle)\\('"+name+"',");
  const start=main.search(re);
  assert.ok(start>=0);
  const end=main.indexOf(name==='qf-lock-challenge' ? '));' : '\n});',start);
  let callback;
  const register=(key,fn)=>{if(key===name) callback=fn;};
  const env={setTimeout,clearTimeout,AbortController,Promise,URL,
    trustedHandle:register,ipcMain:{handle:register},IS_TEST:false,agentHeal:heal,
    lockCall:fn=>fn(),accountGeneration:1,gateUsername:'alice',settings:{auth:{}},
    fs:{},sysPrograms:{},process:{env:{}},devicesMod:{bareNodeId:id=>id.replace(/^node\/\//,'')},
    ...fixture};
  const code=main.slice(start,end+(name==='qf-lock-challenge'?3:4));
  vm.runInNewContext(code,env);
  return {env,callback};
}

test('main process uses the verified local registration only, keeps stale status unknown and drops late account reads',async()=>{
  const statuses=['ONLINE','OFFLINE','STALE','NOT_FOUND'];
  const devices=statuses.map((code,i)=>({...current,id:'node//'+i}));
  const {callback,env}=handler('qf-lock-devices',{
    require:()=>({inspect:async({onRegisteredNode})=>{onRegisteredNode('node//1');return configured;}}),
    lockBridge:{readDevices:async()=>({partial:true,pending:2,devices})},
    extRequest:async(method,url,body,opts)=>{
      assert.equal(opts.retries,0);
      const i=Number(new URL(url).searchParams.get('nodeid'));
      return {status:200,json:{code:statuses[i],online:i===0,fresh:i===0,ok:true,age_ms:10}};
    }
  });
  const page=await callback();
  assert.equal(page.ok,true);
  assert.equal(page.pending,2);
  assert.equal(page.partial,true);
  assert.deepEqual(Array.from(page.devices,d=>d.online),[true,false,null,null]);
  assert.deepEqual(Array.from(page.devices,d=>d.isLocal),[false,true,false,false]);
  const late=callback();
  env.accountGeneration++;
  const denied=await late;
  assert.equal(denied.code,'NEED_LOGIN');
  assert.equal(denied.devices,undefined);
  assert.equal(denied.local,undefined);
  env.settings.auth.manualLogout=true;
  assert.equal((await callback()).code,'NEED_LOGIN');
});

test('partial empty, partial visible, complete and truly empty responses remain distinct',async t=>{
  const p=await panel(t,[
    {ok:true,devices:[],partial:true,pending:2,local:missing},
    {ok:true,devices:[{...current,owner:false}],pending:1,local:configured},
    {ok:true,devices:[current],pending:0,local:configured},
    {ok:true,devices:[],pending:0,local:configured}
  ]);
  assert.match(await p.textContent('#stateBox'),/仍在读取 2 台/);
  assert.doesNotMatch(await p.textContent('#stateBox'),/未登记/);
  assert.equal(await p.locator('#localStatus .btn').count(),1);
  assert.ok(await p.evaluate(()=>window.tick()));
  assert.match(await p.textContent('#stateBox'),/仍在读取 1 台/);
  assert.equal(await p.locator('.dev').count(),1);
  assert.equal(await p.locator('.sw').count(),0);
  await p.evaluate(()=>window.tick());
  assert.equal(await p.locator('.sw').count(),1);
  assert.equal(await p.locator('#stateBox').isVisible(),false);
  assert.equal(await p.evaluate(()=>window.tick()),false);
  await p.click('#refreshDevices');
  assert.match(await p.textContent('#stateBox'),/未登记设备/);
  assert.match(await p.textContent('#localStatus'),/等待服务端确认/);
});

test('retries stop after three reads and never replace an active password form',async t=>{
  const p=await panel(t,[{ok:true,devices:[current],pending:2}]);
  for(let i=0;i<5;i++)await p.evaluate(()=>window.tick());
  assert.deepEqual(await p.evaluate(()=>window.timers.map(t=>t.ms)),[1500,3000,6000]);
  assert.equal(await p.evaluate(()=>window.calls.read),4);
  assert.match(await p.textContent('#stateBox'),/手动刷新/);
  await p.click('#refreshDevices');
  await p.click('.sw');
  const input=p.locator('#list input').first();
  await input.fill('synthetic');
  await p.evaluate(()=>window.tick());
  assert.equal(await input.inputValue(),'synthetic');
  assert.equal(await p.evaluate(()=>window.calls.read),5);
});

test('independent local diagnostics never promise enrollment or install over another owner',async t=>{
  const p=await panel(t,[
    {ok:true,devices:[],local:{...configured,registered:false,registration:'incomplete'}},
    {ok:false,error:'模拟读取错误',local:missing},
    {ok:true,devices:[],local:{registration:'owner-mismatch'}},
    {ok:true,devices:[],local:{registration:'unreadable'}},
    {ok:false,code:'NEED_LOGIN',local:missing}
  ]);
  assert.match(await p.textContent('#localStatus'),/登记材料不完整/);
  assert.equal(await p.locator('.sw').count(),0);
  await p.click('#refreshDevices');
  await p.click('#localStatus .btn');
  assert.match(await p.textContent('#msg'),/已取消/);
  await p.evaluate(()=>window.failInstall=true);
  await p.click('#localStatus .btn');
  assert.equal(await p.locator('#localStatus .btn').isEnabled(),true);
  assert.match(await p.textContent('#msg'),/无法读取/);
  await p.evaluate(()=>{window.failInstall=false;window.installResult={ok:false,reason:'lea-degraded'};});
  await p.click('#localStatus .btn');
  assert.match(await p.textContent('#msg'),/尚未正常/);
  for(const re of [/其他账号/,/保留原登记/]){
    await p.click('#refreshDevices');
    assert.match(await p.textContent('#localStatus'),re);
    assert.equal(await p.locator('#localStatus .btn').count(),0);
  }
  await p.click('#refreshDevices');
  assert.equal(await p.locator('#localStatus').isVisible(),false);
  assert.match(await p.textContent('#stateBox'),/登录/);
});

test('newer data wins and a missing service stays a failure in the UI',async t=>{
  const p=await panel(t,[
    {ok:true,devices:[],delay:true,local:missing},
    {ok:true,devices:[{...current,isLocal:true,online:false}],local:configured}
  ]);
  await p.click('#refreshDevices');
  await p.evaluate(()=>window.replies.shift()());
  assert.match(await p.textContent('#localStatus'),/离线/);
  await p.click('#localStatus .btn');
  assert.match(await p.textContent('#msg'),/未检测/);
  assert.doesNotMatch(await p.textContent('#msg'),/修复完成/);
  assert.equal(await p.evaluate(()=>window.calls.install),0);
});

test('manual diagnostics retain the real network stage and exclude no_agent from success',async()=>{
  for(const [outcome,code,expected] of [['no_agent','service-missing',/未检测/],
    ['unverified','dns-fail',/DNS/],['unverified','tcp-fail',/8443/],['unverified','tls-fail',/安全连接/]]){
    for(const name of ['qf-lock-repair','qf-heal-retry']){
      const r=await handler(name,{runStartupAgentHeal:async()=>({outcome,code})}).callback();
      assert.equal(r.ok,false);
      assert.match(r.message,expected);
    }
  }
  assert.equal(heal.manualHealResult({outcome:'fixed'}).ok,true);
  assert.equal(heal.manualHealResult({outcome:'skipped'}).ok,false);
});

test('the operation ID reaches the challenge issuer through both preload and IPC',async()=>{
  let api,received;
  const {callback}=handler('qf-lock-challenge',{lockBridge:{challenge:(...args)=>{received=args;return {ok:true};}}});
  const bridge={contextBridge:{exposeInMainWorld:(key,x)=>{api=x;}},
    ipcRenderer:{invoke:(channel,...args)=>{assert.equal(channel,'qf-lock-challenge');return callback({},...args);}}};
  vm.runInNewContext(fs.readFileSync(path.join(root,'lock-preload.js'),'utf8'),{require:()=>bridge});
  await api.challenge(current.id,'disarm','op-fixture');
  assert.deepEqual(received,[current.id,'disarm','op-fixture']);
});

test('replacing the device revision renews the ID before issuance and requires a second confirmation',async t=>{
  const locked={...current,locked:true,lockState:'LOCKED'};
  const p=await panel(t,[{ok:true,devices:[locked]},{ok:true,devices:[{...locked,revision:4,lockId:'lock-2'}]}]);
  await p.evaluate(()=>window.submitResult={ok:false,code:'revision-stale'});
  await p.click('#list .btn.danger');
  await p.click('#lockConfirmGo');
  let calls=await p.evaluate(()=>window.calls);
  assert.equal(calls.issue.length,2);
  assert.equal(calls.submit.length,1);
  assert.notEqual(calls.issue[0].operationId,calls.issue[1].operationId);
  assert.equal(calls.issue[0].operationId,calls.submit[0].payload.operationId);
  assert.match(await p.textContent('#lockConfirmState'),/lock-2/);
  await p.evaluate(()=>window.submitResult={ok:true});
  await p.click('#lockConfirmGo');
  calls=await p.evaluate(()=>window.calls);
  assert.equal(calls.submit[1].payload.operationId,calls.issue[1].operationId);
  assert.equal(calls.submit[1].payload.revision,4);
  assert.equal(calls.submit[1].payload.challenge,'test-2');
});

test('cancelled requests cannot overwrite a reopened dialog for the same device',async t=>{
  const locked={...current,locked:true,lockState:'LOCKED'};
  const p=await panel(t,[{ok:true,devices:[locked]}]);
  await p.evaluate(()=>window.holdChallenge=true);
  await p.click('#list .btn.danger');
  await p.click('#lockConfirmCancel');
  await p.evaluate(()=>window.holdChallenge=false);
  await p.click('#list .btn.danger');
  await p.evaluate(()=>{window.replies.shift()();window.holdSubmit=true;});
  await p.click('#lockConfirmGo');
  const calls=await p.evaluate(()=>window.calls);
  assert.equal(calls.submit[0].payload.challenge,'test-2');
  await p.click('#lockConfirmCancel');
  await p.click('#list .btn.danger');
  await p.evaluate(()=>window.replies.shift()());
  assert.equal(await p.locator('#lockConfirmModal').isVisible(),true);
  assert.equal(await p.evaluate(()=>window.calls.submit.length),1);
  assert.equal(await p.textContent('#msg'),'');
});

test('a partial refresh that omits the device never resubmits using its old snapshot',async t=>{
  const p=await panel(t,[{ok:true,devices:[{...current,locked:true}]},{ok:true,devices:[],pending:2}]);
  await p.evaluate(()=>window.submitResult={ok:false,code:'revision-stale'});
  await p.click('#list .btn.danger');
  await p.click('#lockConfirmGo');
  assert.match(await p.textContent('#lockConfirmErr'),/未能确认/);
  await p.click('#lockConfirmGo');
  assert.equal(await p.evaluate(()=>window.calls.submit.length),1);
  assert.equal(await p.evaluate(()=>window.calls.issue.length),1);
});
