'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const main=fs.readFileSync(require.resolve('../main.js'),'utf8');
const start=main.indexOf('let rendererCrashRebuilds =');
const source=main.slice(start,main.indexOf('function showMain()',start));
const shutdown=main.indexOf("app.on('window-all-closed',");
function fixture(){
  const actions=[],queue=[],listeners={};
  const c={sessionCtx:{nodeId:'a',name:'First',mode:'desktop',url:'not-retained'},
    win:{isDestroyed:()=>false,destroy(){this.isDestroyed=()=>true;c.win=null;listeners['window-all-closed']();}},
    accountGeneration:7,activeConsoleUser:'user',viewMgr:{state:()=>({loggedIn:true})},
    accountLogout:null,settings:{auth:{}},gateDecision:null,appQuitting:false,
    watchdog:{getAttemptInfo:()=>({stopped:false})},openSession:(...args)=>actions.push(args),
    setImmediate:f=>queue.push(f),stopDesktopWindow(){},bootLog(){},process:{platform:'win32'},
    app:{on:(event,f)=>{listeners[event]=f;},quit:()=>actions.push('quit'),exit:n=>actions.push('exit'+n)},
    dialog:{showErrorBox:()=>actions.push('error')},createWindow(){c.win={isDestroyed:()=>false};actions.push('create');return true;}};
  vm.runInNewContext(source+'\n'+main.slice(shutdown,main.indexOf('\n});',shutdown)+4),c);
  function crash(){
    c.handleRenderProcessGone({},{});c.sessionCtx=null;
    c.accountGeneration++;
  }
  return {c,actions,crash,finish:()=>queue.shift()(),listeners};
}
test('resume re-enters the authenticated route exactly once for the same owner without retaining a URL',()=>{
  const {c,actions,crash,finish}=fixture();
  assert.deepEqual(Object.keys(c.rememberInterruptedDesktop()).sort(),['account','name','nodeId']);
  crash();assert.deepEqual(actions,[]);
  finish();c.recoverDesktopAfterCrash(7);assert.deepEqual(actions,['create']);
  c.recoverDesktopAfterCrash(8);c.recoverDesktopAfterCrash(8);
  assert.deepEqual(actions,['create',['a','First','desktop']]);
});
for (const kind of ['other account','signout','newer session','access denied','logged out','cancelled','file browser']){
  test('never restore after '+kind,()=>{
    const {c,actions,crash,finish}=fixture();
    if(kind==='cancelled')c.watchdog.getAttemptInfo=()=>({stopped:true});
    if(kind==='file browser')c.sessionCtx.mode='files';
    crash();finish();
    if(kind==='other account')c.activeConsoleUser='user2';
    if(kind==='signout')c.settings.auth.manualLogout=true;
    if(kind==='newer session')c.sessionCtx={nodeId:'b',mode:'desktop'};
    if(kind==='access denied')c.gateDecision={};
    if(kind==='logged out')c.viewMgr.state=()=>({loggedIn:false});
    c.recoverDesktopAfterCrash(8);
    c.activeConsoleUser='user';c.settings.auth.manualLogout=false;c.sessionCtx=null;c.gateDecision=null;
    c.viewMgr.state=()=>({loggedIn:true});
    c.recoverDesktopAfterCrash(8);
    assert.deepEqual(actions,['create']);
  });
}
test('ordinary window close still quits and quit during recovery never respawns',()=>{
  const {c,actions,crash,finish,listeners}=fixture();
  crash();c.appQuitting=true;finish();assert.deepEqual(actions,[]);
  listeners['window-all-closed']();assert.deepEqual(actions,['quit']);
});
test('a failed rebuild produces native feedback instead of a hidden process',()=>{
  const {c,actions,crash,finish}=fixture();
  c.createWindow=()=>false;
  crash();finish();assert.deepEqual(actions,['error','exit1']);
});
