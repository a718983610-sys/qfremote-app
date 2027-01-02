'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const src=readFileSync(join(__dirname,'../main.js'),'utf8');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
function pending(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}
function fn(name){
  const at=src.indexOf('function '+name+'(');
  if (at<0) return '';
  return src.slice(src.lastIndexOf('\n',at)+1,src.indexOf('\n}',at)+2);
}
function ipc(name){
  const at=src.indexOf("('"+name+"', async () => {");
  assert.ok(at>0);
  return src.slice(src.lastIndexOf('\n',at)+1,src.indexOf('\n});',at)+4);
}
function fixture(){
  const handlers={}, events=[], requests=[];
  const register=(id,h)=>{handlers[id]=h;};
  const userCookie=[{name:'xid',value:'A',domain:'app.qfremote.top',path:'/'}];
  const store={cookies:{get:async()=>userCookie,flushStore:async()=>{events.push('flushed');}}};
  const url='https://app.qfremote.top/';
  const s={
    URL,AbortController,AbortSignal,Date,setTimeout,clearTimeout,Promise,performance,
    setInterval(f){s.beat=f;return {};},heartbeatTimer:null,
    win:{isDestroyed:()=>false},view:{webContents:{getURL:()=>url,isDestroyed:()=>false,loadURL:()=>events.push('load')}},
    viewMgr:{noteLogout:()=>events.push('logout'),state:()=>({loggedIn:true})},
    desktopWindow:{active:()=>false},openSessionSeq:0,leaLoginRetryInstance:null,
    clearAccountPresentation(){},stopDesktopWindow(){},notifyLeaLogout:async()=>{},recoverConsoleViewAfterLogout(){},
    reloadSocialViewsToStart(){},showView(){},isTargetUrl:()=>true,consoleLoaded:true,aboutWin:null,
    gateView:null,extBarView:null,homeView:null,sessionView:null,devicesView:null,
    requestVerifiedServices:()=>{},gateDecision:null,gateUsername:'alice',licenseCheckBusy:false,licenseCheckedSession:false,licenseErrorToastShown:false,
    settings:{auth:{manualLogout:false}},credStore:{clear:()=>events.push('vault'),has:()=>false},
    saveSettings:()=>events.push('saved'),authSession:()=>store,consoleSession:()=>store,
    autologinMod:{clearConsoleSession:async()=>{events.push('clear');}},
    flushConsoleCookies:()=>events.push('flush'),lastLoginPostAt:0,lastSubTerminateAt:0,
    svcUrlsMod:require('../svc-urls.js'),svcUrls:{pointsApi:()=>'heartbeat',forumApi:()=>url+'forum/logout',adminApi:key=>url+'admin/'+key},
    FRIENDS_URL:url,FRIENDS_FALLBACK_URL:null,CONSOLE_URL:url,
    dialog:{showMessageBox:async()=>({response:0})},ipcMain:{handle:register},trustedHandle:register,
    extRequest:async(method,target,body,opts)=>{requests.push({target,opts});return {status:200};},
    bootLog(){},licenseToast:()=>events.push('toast'),refreshAccountTheme(){},hideGate(){},
    handleForceLogoutSignal:async()=>events.push('forced'),
    licenseMod:{resolveGateAction:()=>({kind:'none'})},
    applyGateAction:async()=>false,reportDevice:async()=>null,fetchLicenseMeRaw:async()=>({username:s.gateUsername}),
    toolbarView:null,isAdminUser:false,lastAdminCheckAt:0,adminCheckSeq:0,
    accountGeneration:1,activeConsoleUser:'alice',accountLogout:null,lastAccountPost:0,
  };
  const methods=['fetchLicenseMe','checkAdminStatus','broadcastAdmin','resetAdminStatus','beginConsoleLogin','observeConsoleAccount','handleManualLogout','terminateSubSessions','startPointsHeartbeat','runLicenseGateCheck','recheckLicense'];
  vm.runInNewContext(methods.map(fn).join('\n')+'\n'+ipc('qf-logout-request')+'\n'+ipc('qf-gate-logout'),s);
  function login(user){
    if(s.observeConsoleAccount)s.observeConsoleAccount(user);
    else {s.gateUsername=user;s.licenseCheckedSession=false;}
    s.gateUsername=user;
    s.settings.auth.manualLogout=false;
  }
  return {s,events,handlers,login,requests};
}

for(const name of ['qf-logout-request','qf-gate-logout'])test(name+' clears local state before network cleanup and uses only old cookies',async()=>{
  const {s,events,handlers,requests}=fixture();
  const blocked=pending();
  s.extRequest=async(method,target,body,opts)=>{requests.push({target,opts});return blocked.promise;};
  try {
    const result=handlers[name]();
    await turn();
    assert.ok(events.includes('saved'));
    assert.ok(events.includes('clear'));
    assert.equal(s.settings.auth.manualLogout,true);
    assert.equal(events.filter(e=>e==='clear').length,1);
    assert.equal(events.filter(e=>e==='logout').length,1);
    assert.equal(events.at(-1),'load');
    assert.equal((await result).ok,true);
    assert.equal(requests.length,4);
    assert.ok(requests.some(r=>r.target==='https://app.qfremote.top/logout'));
    for(const {opts} of requests){
      assert.equal(opts.cookieHeader,'xid=A');
      assert.equal(opts.retries,0);
      assert.ok(opts.signal);
    }
  } finally {blocked.resolve({status:200});}
});

test('an old force-logout heartbeat cannot end the successor account',async()=>{
  const {s,events,login}=fixture();
  const reply=pending();
  s.extRequest=()=>reply.promise;
  s.startPointsHeartbeat();
  const beat=s.beat();
  login('bob');
  reply.resolve({status:200,json:{forceLogout:true}});
  await beat;
  assert.deepEqual(events,[]);
  await s.beat();
  assert.deepEqual(events,['forced']);
});

test('the new user can check a license while a previous user is pending',async()=>{
  const {s,events,login}=fixture();
  const alice=pending(),bob=pending();
  let count=0;
  s.fetchLicenseMeRaw=()=>++count===1?alice.promise:bob.promise;
  const first=s.runLicenseGateCheck();
  await turn();
  login('bob');
  const second=s.runLicenseGateCheck();
  await turn();
  assert.equal(count,2);
  alice.resolve({username:'alice',forceLogout:true});
  await first;
  assert.equal(s.gateUsername,'bob');
  assert.equal(s.licenseCheckBusy,true);
  bob.resolve({username:'bob'});
  await second;
  assert.equal(s.licenseCheckBusy,false);
  assert.deepEqual(events,[]);
});

test('logout in the middle of a device report ignores stale gates and follow-up reads',async()=>{
  const {s,events}=fixture();
  const report=pending();
  s.reportDevice=()=>report.promise;
  s.applyGateAction=async()=>{events.push('old action');return false;};
  s.fetchLicenseMeRaw=async()=>{events.push('old read');return null;};
  const started=s.runLicenseGateCheck();
  await s.handleManualLogout();
  report.resolve({deviceForceLogout:true});
  await started;
  assert.equal(events.includes('old action'),false);
  assert.equal(events.includes('old read'),false);
  assert.equal(events.includes('toast'),false);
});

test('account switching while confirming a dialog leaves the new user signed in',async()=>{
  const {s,login,events,handlers}=fixture();
  const dialog=pending();
  s.dialog.showMessageBox=()=>dialog.promise;
  const result=handlers['qf-logout-request']();
  login('bob');
  dialog.resolve({response:0});
  const reply=await result;
  assert.equal(reply.cancelled,true);
  assert.equal(events.length,0);
});

test('late manual recheck and About license reads do not display data or sign out a successor',async()=>{
  for(const name of ['recheckLicense','fetchLicenseMe']){
    const {s,login,events}=fixture();
    const old=pending();
    s.fetchLicenseMeRaw=()=>old.promise;
    const started=s[name]();
    login('bob');
    old.resolve({username:'alice',forceLogout:true});
    const value=await started;
    if(name==='fetchLicenseMe') assert.equal(value,null);
    else assert.equal(value.cancelled,true);
    assert.equal(s.gateUsername,'bob');
    assert.deepEqual(events,[]);
  }
});

test('failed report from a previous login of the same user cannot affect the new session',async()=>{
  const {s,login,events}=fixture();
  let reject;
  s.reportDevice=()=>new Promise((_,fail)=>{reject=fail;});
  const first=s.runLicenseGateCheck();
  s.lastLoginPostAt=Date.now();
  login('alice');
  reject(new Error('reset'));
  await first;
  assert.deepEqual(events,[]);
  assert.equal(s.licenseErrorToastShown,false);
});

test('logout and delayed cookie cleanup give precedence to the next login',async()=>{
  const {s,login,events,handlers}=fixture();
  const read=pending();
  s.authSession().cookies.get=()=>read.promise;
  const logout=handlers['qf-gate-logout']();
  await turn();
  assert.ok(s.settings.auth.manualLogout);
  login('bob');
  read.resolve([{domain:'app.qfremote.top',name:'xid',value:'A'}]);
  assert.equal((await logout).cancelled,true);
  assert.equal(s.settings.auth.manualLogout,false);
  assert.equal(events.includes('clear')||events.includes('load'),false);
});

test('admin indicator is checked on login, cleared on switch and never sourced from the users list',async()=>{
  const {s,login}=fixture();
  const flags=[],paths=[];
  s.toolbarView={webContents:{isDestroyed:()=>false,send:(key,value)=>flags.push(value)}};
  s.extRequest=async(_,target)=>{paths.push(target);return {status:200,json:{ok:true,user:'alice'}};};
  await s.checkAdminStatus();
  assert.equal(flags.at(-1),true);
  login('bob');
  assert.equal(flags.at(-1),false);
  const late=pending();
  s.extRequest=(_,target)=>{paths.push(target);return late.promise;};
  const bob=s.checkAdminStatus();
  login('carol');
  s.extRequest=async(_,target)=>{paths.push(target);return {status:403,json:{ok:false}};};
  await s.checkAdminStatus();
  late.resolve({status:200,json:{ok:true,user:'bob'}});
  await bob;
  assert.equal(flags.at(-1),false);
  assert.deepEqual(paths,Array(3).fill('https://app.qfremote.top/admin/me'));
  assert.match(fn('processAuthPage'),/viewMgr\.noteLogin\(\);\s*(?:void )?checkAdminStatus\(\)/);
});

test('a login request fences the prior heartbeat even before the page changes',async()=>{
  const {s,events}=fixture();
  const old=pending();
  s.extRequest=()=>old.promise;
  s.startPointsHeartbeat();
  const first=s.beat();
  s.beginConsoleLogin();
  old.resolve({status:200,json:{forceLogout:true}});
  await first;
  assert.deepEqual(events,[]);
  assert.equal(s.activeConsoleUser,null);
});

test('offline cleanup removes copied session cookies and leaves unrelated sites and preferences intact',async()=>{
  const auto=require('../autologin');
  const removed=[];
  const cookies=[
    {name:'xid',domain:'app.qfremote.top'}, {name:'xid.sig',domain:'.qfremote.top'},
    {name:'qfr_frd',domain:'social.qfremote.top'}, {name:'qfr_frm',domain:'ext.qfremote.top'},
    {name:'qfr_ext',domain:'ext.qfremote.top'}, {name:'language',domain:'ext.qfremote.top'},
    {name:'xid',domain:'other.example.org'}
  ];
  const ses={cookies:{remove:async(url,name)=>removed.push(name)}};
  const serviceUrls=['https://social.qfremote.top','https://ext.qfremote.top'];
  await auto.clearConsoleSession(ses,'https://app.qfremote.top',{cookies,serviceUrls});
  assert.deepEqual(removed,['xid','xid.sig','qfr_frd','qfr_frm','qfr_ext']);
  removed.length=0;
  await auto.clearConsoleSession(ses,'https://app.qfremote.top',{cookies,serviceUrls,current:()=>!removed.length});
  assert.deepEqual(removed,['xid']);
});
