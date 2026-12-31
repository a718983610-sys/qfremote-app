'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const vm = require('node:vm');
const path = require('node:path');
const fs = require('node:fs');
const root = path.join(__dirname,'..');
const auto = require(path.join(root,'autologin.js'));
const main = fs.readFileSync(path.join(root,'main.js'),'utf8');
function fn(name){
  const at=main.indexOf('function '+name+'(');
  assert.ok(at>0);
  return main.slice(main.lastIndexOf('\n',at)+1,main.indexOf('\n}',at)+2);
}
function storage(items={}) {
  return {items,getItem:k=>items[k]??null,removeItem:k=>{delete items[k];},setItem:(k,v)=>{items[k]=v;}};
}
function page() {
  const tags={};
  const el=(id,props={})=>tags[id]={hidden:false,value:'',getBoundingClientRect:()=>({width:20,height:20}),...props};
  el('authRoot',{contains:t=>t===tags.loginForm});
  el('loginForm',{contains:t=>Object.keys(tags).some(k=>k.startsWith('li-')&&tags[k]===t)});
  el('shellRoot',{hidden:true});
  el('li-user',{value:'manually-entered'});el('li-pass',{value:'typed-by-user'});
  el('li-rem',{checked:true});el('li-save',{checked:false});
  const document={getElementById:id=>tags[id]??null,querySelector:()=>null};
  const localStorage=storage({'qf-console-login-prefs':'{"rem":true,"saveCred":false}'});
  const sessionStorage=storage({qfShellPendingLogin:'{"u":"old","p":"retired"}'});
  const env={document,window:{getComputedStyle:el=>({display:el.hidden?'none':'block'})},localStorage,sessionStorage};
  const run=source=>vm.runInNewContext(source,env);
  return {tags,el,env,detect:()=>run(auto.DETECT_JS),inject:()=>run(auto.buildInjectScript({
    username:'legacy',password:'must-never-be-copied',rememberDevice:false,rememberPassword:true,
  }))};
}
test('the current console owns its two preferences, password and submission',()=>{
  const {tags,env,inject,detect}=page();
  const current = detect();
  assert.equal(current.state,'login');
  assert.equal(current.template,'spa');
  assert.equal(current.pending,null);
  const reply=inject();
  assert.equal(reply.ok,true);
  assert.equal(reply.rememberDevice,true);
  assert.equal(reply.rememberAccount,false);
  assert.equal(tags['li-user'].value,'manually-entered');
  assert.equal(tags['li-pass'].value,'typed-by-user');
  assert.equal(env.sessionStorage.getItem('qfShellPendingLogin'),null);
  assert.doesNotMatch(JSON.stringify(env.localStorage.items),/retired|must-never|typed-by-user/);
  assert.equal(inject().ok,true);
});
test('registration, hidden forms, detached fields and two-factor prompts cannot receive a password',()=>{
  for (const mode of ['register','hidden','detached','token']) {
    const {tags,el,inject,detect}=page();
    if(mode==='register') { delete tags.loginForm;el('regForm'); }
    if(mode==='hidden') tags.loginForm.hidden=true;
    if(mode==='detached') tags.loginForm.contains=()=>false;
    if(mode==='token') el('tokenpanel');
    assert.notEqual(detect().state,'login',mode);
    assert.equal(inject().ok,false,mode);
    assert.equal(tags['li-pass'].value,'typed-by-user');
  }
});
test('a cold console restores a verified identity only and never harvests a stale password',()=>{
  const {env,tags,detect}=page();
  tags.shellRoot.hidden=false; tags.authRoot.hidden=true;
  env.S={auth:'in',user:'bob'};
  const signedIn=detect();
  assert.equal(signedIn.username,'bob');
  assert.equal(signedIn.pending,null);
  assert.equal(signedIn.rememberDevice,true);
  env.S.auth='out';
  assert.notEqual(detect().state,'console');
});
test('probe requires account evidence, separates denial and outage, and never follows redirects',async t=>{
  const index=fs.readFileSync(path.resolve(root,'../server/webapp/index.html'),'utf8');
  const rows=[
    [200,index,'unknown'], [200,'x'.repeat(600),'unknown'], [200,'{"ok":true}','unknown'],
    [200,'{"ok":true,"username":"alice"}','active'], [200,'{"ok":true,"user":"bob"}','active'],
    [200,'{"ok":true,"username":"alice","forceLogout":true}','denied'],
    [401,'{}','expired'],[403,'{}','denied'],[503,'{}','unknown'],[302,'','unknown'],
  ];
  const requests=[];
  const server=http.createServer((req,res)=>{
    requests.push([req.method,req.url,req.headers.cookie]);
    const [status,body]=rows[requests.length-1]||[500,''];
    res.writeHead(status,status===302?{Location:'/'}:{});
    res.end(body);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  for(const [, ,state] of rows){
    const r=await auto.httpProbeSession({baseUrl:'http://127.0.0.1:'+server.address().port+'/',cookieHeader:'xid=fixture'});
    assert.equal(r.alive,state==='active');
    assert.equal(r.state,state);
  }
  assert.equal(requests.length,rows.length);
  for(const req of requests)assert.deepEqual(req,['GET','/license/api/me','xid=fixture']);
});
test('no speculative credential submission on startup, including outages and explicit logout',async()=>{
  for(const state of ['active','expired','denied','unknown','manual','no-cookie']){
    const events=[];
    const ctx={URL,svcUrlsMod:require('../svc-urls.js'),safeMode:false,settings:{auth:{manualLogout:state==='manual'}},accountGeneration:1,
      lastLoginPostAt:0,authSession:()=>({cookies:{get:async()=>state==='no-cookie'?[]:[{name:'xid',value:'a',domain:'app.qfremote.top',hostOnly:true}]}}),
      CONSOLE_URL:'https://app.qfremote.top/',clientVersion:{getClientVersion:()=>''},silentLoginInFlight:false,
      autologinMod:{httpProbeSession:async()=>{events.push('get');return {state,alive:state==='active'};}},
      credStore:{has:()=>true,load:()=>{events.push('load-secret');return {};}},
      authPolicy:{decide:()=>({action:'silent-login'}),noteAttempt(){},noteFailure(){}},
      silentLoginWithCreds:async()=>{events.push('post');return false;},processAuthPage:async()=>{},
      scheduleLoginNotifyCheck:()=>{},
    };
    vm.runInNewContext(fn('startupAuthFlow'),ctx);
    await ctx.startupAuthFlow();
    assert.deepEqual(events,['manual','no-cookie'].includes(state)?[]:['get'], state);
  }
});
test('a late legacy login cannot replace cookies after a logout or account switch',async()=>{
  const events=[];
  const ctx={URL,settings:{auth:{}},accountGeneration:2,lastLoginPostAt:0,
    clientVersion:{getClientVersion:()=>''},CONSOLE_URL:'https://app.qfremote.top/',authSession:()=>({}),flushConsoleCookies(){},
    autologinMod:{httpSilentLogin:async opts=>{events.push(new URL(opts.baseUrl).pathname);ctx.accountGeneration++;return {ok:true,setCookies:['xid=old']};},
      applySetCookies:async()=>{events.push('set');return 1;}},
  };
  vm.runInNewContext(fn('silentLoginWithCreds'),ctx);
  assert.equal(await ctx.silentLoginWithCreds({username:'alice',password:'placeholder'}),false);
  assert.deepEqual(events,['/qf-login']);
});

test('a slow-drip session probe has a total deadline, not an inactivity-only timeout',async t=>{
  const server=http.createServer((req,res)=>{
    res.writeHead(200);
    const timer=setInterval(()=>res.write(' '),10);
    res.once('close',()=>clearInterval(timer));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const start=Date.now();
  const reply=await auto.httpProbeSession({baseUrl:'http://127.0.0.1:'+server.address().port,timeoutMs:200});
  assert.equal(reply.state,'unknown');
  assert.ok(Date.now()-start<2500);
});

test('a retiring login stops between two cookie writes',async()=>{
  const written=[];
  const target={cookies:{set:async c=>{written.push(c.name);}}};
  await auto.applySetCookies(target,['xid=mock-a; Secure','xid.sig=mock-b; Secure'],
    'https://app.qfremote.top/',()=>!written.length);
  assert.deepEqual(written,['xid']);
});

test('the initial console navigation starts without waiting for the account probe',()=>{
  const boot=fn('createWindow');
  const probe=boot.indexOf('startupAuthFlow()');
  assert.ok(probe>0 && boot.lastIndexOf('view.webContents.loadURL(CONSOLE_URL)',probe)>=0);
  assert.doesNotMatch(boot,/await startupAuthFlow|startupAuthFlow\(\)\.then/);
});
