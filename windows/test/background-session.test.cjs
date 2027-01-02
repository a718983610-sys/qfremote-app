'use strict';
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const base=path.join(__dirname,'..');
const source=fs.readFileSync(path.join(base,'main.js'),'utf8');
const modern=source.includes("trustedOn('qf-sessionbar-back'");
function block(name,end='\n}') {
  const i=source.indexOf(name);
  assert.notEqual(i,-1,name);
  return source.slice(i,source.indexOf(end,i)+end.length);
}
function fixture(){
  const wc=()=>({messages:[],loads:[],isDestroyed:()=>false,send(...a){this.messages.push(a);},
    loadURL(u){this.loads.push(u);return Promise.resolve();},focus(){this.focused=true;}});
  const view=()=>({webContents:wc(),setVisible(v){this.visible=v;},setBounds(b){this.bounds=b;}});
  const handlers={},calls=[];
  let key='session';
  const ctx={nodeId:'A',mode:'desktop',name:'Work A',modeLabel:'远程桌面',state:'connected',barId:7,accountGeneration:2};
  const s={handlers,sessionCtx:ctx,sessionView:view(),sessionBarView:view(),toolbarView:view(),
    devicesView:view(),socialViews:{chat:view(),friends:view(),forum:view()},homeView:view(),extBarView:view(),gateView:view(),view:view(),
    desktopWindow:{active:()=>false},desktopFocus:null,desktopChromeActive:()=>key==='session'&&!s.browsingExt&&!s.gateDecision,
    refreshDesktopChrome(){},focusDesktopContent(){},broadcastViewState(){},activeKey:()=>key,activeWc:()=>s.sessionView.webContents,
    win:{getContentBounds:()=>({width:900,height:600}),isVisible:()=>true,isDestroyed:()=>false,isFocused:()=>true,focus(){}},
    viewMgr:{state:()=>({loggedIn:true}),switchTo:k=>{key=k;},markUnloaded:()=>calls.push('unloaded')},
    showView(k){key=k;s.applyViewVisibility();s.layout();},gateDecision:null,browsingExt:false,extReturnGate:false,extReturnRecheck:false,
    openSessionSeq:0,sessionRelayOrigin:'',settings:{auth:{}},accountGeneration:2,accountLogout:null,
    DESKTOP_CHROME_HEIGHT:44,TOOLBAR_HEIGHT:52,SESSION_BAR_HEIGHT:40,EXT_BAR_HEIGHT:40,
    trustedOn:(k,f)=>{handlers[k]=f;},ipcMain:{on:(k,f)=>{handlers[k]=f;}},
    sessionWiring:{stop:()=>calls.push('stop'),resolveSessionBase:async()=>{throw new Error('unnecessary routing');}},
    watchdog:{reset(){calls.push('reset');},getAttemptInfo:()=>({})},devicesMod:require('../devices'),
    qfProtocol:{unbindSession:()=>calls.push('unbind')},reconnectTicketStore:{stopSession:()=>calls.push('ticket')},
    stopSessionStatePoll:()=>calls.push('poll'),bootLog(){},stopDesktopWindow(){},setSessionState(v){ctx.state=v;}};
  const listen=modern?'trustedOn':'ipcMain.on';
  const methods=['layout','applyViewVisibility','sendSessionBarState','closeSession','sessionInBackground','bringSessionForward'];
  vm.runInNewContext([...methods.map(k=>block('function '+k+'(')),
    block((modern?'async ':'')+'function openSession('),
    block(listen+"('qf-sessionbar-back',",'\n});'),block(listen+"('qf-nav',",'\n});')].join('\n'),s);
  const nav=k=>handlers['qf-nav']({sender:s.toolbarView.webContents},k);
  const action=(name,id=7,sender=s.sessionBarView.webContents)=>handlers['qf-sessionbar-back']({sender},name,id);
  return {s,ctx,nav,action,calls};
}
test('home and social tabs keep exactly one visible session with status and return without routing',async()=>{
  const {s,nav,action,calls}=fixture();
  for(const k of ['home','friends','chat','forum','home-page']){
    nav(k);
    assert.equal(s.sessionBarView.visible,true,k);
    assert.equal(s.sessionView.visible,false,k);
    const [channel,state]=s.sessionBarView.webContents.messages.at(-1);
    assert.equal(channel,'qf-sessionbar-state');
    assert.equal(state.state,'connected');
    assert.equal(state.background,true);
    assert.equal(state.barId,7);
    const v=k==='home'?s.devicesView:k==='home-page'?s.homeView:s.socialViews[k];
    assert.equal(v.bounds.y,92);
    action('resume');
    assert.equal(s.activeKey(),'session');
    assert.equal(s.sessionView.visible,true);
    assert.equal(s.view.bounds.y,52);
  }
  nav('home');
  await s.openSession('node//A','Work A','desktop');
  assert.equal(s.activeKey(),'session');
  assert.equal(s.sessionView.webContents.loads.length,0);
  assert.deepEqual(calls,[]);
});
test('disconnect from background preserves current page, closes the transport and removes the strip',()=>{
  const {s,nav,action,calls}=fixture();
  nav('friends');action('close');
  assert.equal(s.activeKey(),'friends');
  assert.equal(s.sessionCtx,null);
  assert.equal(s.sessionBarView.visible,false);
  assert.equal(s.socialViews.friends.bounds.y,52);
  assert.deepEqual(s.sessionView.webContents.loads,['about:blank']);
  assert.ok(calls.includes('reset') && calls.includes('poll'));
  if (modern) assert.ok(['ticket','stop','unbind'].every(k=>calls.includes(k)));
  action('resume');action('close');
  assert.equal(s.sessionView.webContents.loads.length,1);
});
test('old controls and untrusted senders cannot close or surface a different session',()=>{
  const {s,nav,action,calls}=fixture();
  nav('forum');
  for(const k of ['resume','close']){action(k,6);action(k,7,s.homeView.webContents);}
  action('unknown');action('close',null);
  assert.equal(s.activeKey(),'forum');
  assert.ok(s.sessionCtx);
  assert.deepEqual(calls,[]);
});
test('extension toolbar, session strip and content occupy distinct rows, gate always wins',()=>{
  const {s,action}=fixture();
  s.browsingExt=true;s.applyViewVisibility();s.layout();
  assert.equal(s.sessionBarView.visible,true);
  assert.equal(s.sessionBarView.bounds.y,52);
  assert.equal(s.extBarView.bounds.y,92);
  assert.equal(s.homeView.bounds.y,132);
  action('resume');
  assert.equal(s.browsingExt,false);
  assert.equal(s.sessionView.visible,true);
  s.gateDecision={};s.applyViewVisibility();s.layout();
  assert.equal(s.gateView.visible,true);
  assert.equal(s.sessionBarView.visible,false);
  assert.equal(s.gateView.bounds.y,52);
});
test('account-bound access and current sender are required to return to a live session',()=>{
  const {s,nav,action}=fixture();
  nav('home');s.accountGeneration++;
  action('resume');assert.equal(s.activeKey(),'devices');
  s.accountGeneration--;s.settings.auth.manualLogout=true;
  action('resume');assert.equal(s.activeKey(),'devices');
});
test('new sign-in and identity change retire hosted sessions before reusing the UI',()=>{
  for(const action of ['post','switch']){
    const {s,nav,calls}=fixture();
    nav('friends');
    Object.assign(s,{activeConsoleUser:'first',lastAccountPost:50,lastLoginPostAt:50,
      gateCredsMemory:null,gateUsername:'',gateForced:false,devicesLanded:true,resetAdminStatus(){},
      licenseCheckBusy:false,licenseCheckedSession:false,licenseErrorToastShown:false,notifyLeaLogout:async()=>{}});
    vm.runInNewContext(block('function beginConsoleLogin(')+'\n'+block('function observeConsoleAccount('),s);
    if(action==='post')s.beginConsoleLogin();else s.observeConsoleAccount('second');
    assert.equal(s.sessionCtx,null);
    assert.equal(s.accountGeneration,3);
    assert.deepEqual(s.sessionView.webContents.loads,['about:blank']);
    assert.equal(calls.filter(k=>k==='unloaded').length,1);
  }
});

if (modern) test('IPC accepts only explicit actions bound to a positive session number',()=>{
  const {validateIpcArgs}=require('../ipc-trust');
  for(const action of ['close','resume']){
    assert.ok(validateIpcArgs('qf-sessionbar-back',[action,8]).ok);
    for(const id of [-1,0,1.5,'1',null,undefined,Infinity])assert.equal(validateIpcArgs('qf-sessionbar-back',[action,id]).ok,false);
  }
  for(const args of [[],['close'],['other',8],['resume',1,'x']])assert.equal(validateIpcArgs('qf-sessionbar-back',args).ok,false);
  assert.ok(validateIpcArgs('qf-nav',['disconnect']).ok);
});
