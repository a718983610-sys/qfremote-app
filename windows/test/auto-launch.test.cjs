'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {setImmediate:tick}=require('node:timers/promises');
const load=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const main=load('main.js');
const functions=main.slice(main.indexOf('function readAutoLaunch('),main.indexOf('\n}',main.indexOf('function applyAutoLaunchDefault('))+2);
function setup() {
  const state={openAtLogin:false};
  const events=[],writes=[],saved=[];
  const ctx={
    IS_TEST:false,PREVIEW:false,process:{platform:'win32'},settings:{},
    app:{isPackaged:true,getLoginItemSettings(){return {...state};},setLoginItemSettings(opts){
      writes.push(opts.openAtLogin);
      if(ctx.deny)throw Error('blocked');
      if(!ctx.ignore)state.openAtLogin=opts.openAtLogin;
    }},
    saveSettings(){saved.push({...ctx.settings});},bootLog:tag=>events.push(tag)
  };
  vm.runInNewContext(functions,ctx);
  return {ctx,state,events,saved,writes};
}
test('a failed default retries only when needed; successful launch settings survive restart',()=>{
  const {ctx,events,writes,state}=setup();
  ctx.deny=true;
  ctx.applyAutoLaunchDefault();
  assert.deepEqual(writes,[true]);
  assert.equal(ctx.settings.autoLaunchConfigured,false);
  assert.deepEqual(events,['autolaunch.set-failed']);
  ctx.deny=false;
  ctx.applyAutoLaunchDefault();
  assert.equal(ctx.settings.autoLaunchConfigured,true);
  assert.equal(state.openAtLogin,true);
  state.openAtLogin=false;
  ctx.applyAutoLaunchDefault();
  assert.equal(state.openAtLogin,false);
  assert.deepEqual(writes,[true,true]);
});
test('manual opt-out survives both OS rejection and restart',()=>{
  const {ctx,writes,state}=setup();
  state.openAtLogin=true;
  ctx.ignore=true;
  const result=ctx.writeAutoLaunch(false,true);
  assert.equal(result.ok,false);
  assert.equal(result.actual,true);
  assert.equal(ctx.settings.autoLaunchPreference,false);
  ctx.ignore=false;
  ctx.applyAutoLaunchDefault();
  ctx.applyAutoLaunchDefault();
  assert.deepEqual(writes,[false,false]);
  assert.equal(state.openAtLogin,false);
  assert.equal(ctx.settings.autoLaunchConfigured,true);
});
test('unavailable and disabled OS status are distinct; no registration in previews or outside Windows',()=>{
  const {ctx,writes,state}=setup();
  ctx.PREVIEW=true;
  ctx.applyAutoLaunchDefault();
  ctx.PREVIEW=false;
  ctx.process.platform='linux';
  ctx.applyAutoLaunchDefault();
  ctx.process.platform='win32';
  state.openAtLogin=true;
  state.executableWillLaunchAtLogin=false;
  assert.equal(ctx.readAutoLaunch(),false);
  ctx.app.getLoginItemSettings=()=>{throw Error('cannot query');};
  ctx.applyAutoLaunchDefault();
  assert.equal(ctx.readAutoLaunch(),null);
  assert.deepEqual(writes,[]);
  assert.equal(ctx.settings.autoLaunchConfigured,undefined);
});
test('deferred read cannot override a manual change and failure restores the actual checkbox',async()=>{
  const html=load('toolbar.html');
  const script=html.slice(html.indexOf("  const box = document.getElementById('al');"),html.indexOf('  refreshLaunch();')+18);
  const notices=[],events={};
  const box={checked:false,disabled:false,addEventListener:(key,listener)=>{events[key]=listener;}};
  let oldRead,complete;
  const ctx={document:{getElementById:()=>box},window:{addEventListener:()=>{}},
    showToolbarMessage:x=>notices.push(x),
    qfNav:{getAutoLaunch:()=>new Promise(done=>{oldRead=done;}),setAutoLaunch:()=>new Promise(done=>{complete=done;})}};
  vm.runInNewContext(script,ctx);
  box.checked=true;
  const first=events.change();
  assert.ok(box.disabled);
  complete({actual:true,ok:true});
  await first;
  oldRead(false);
  await tick();
  assert.equal(box.checked,true);
  assert.equal(box.disabled,false);
  box.checked=false;
  const second=events.change();
  complete({actual:true,ok:false});
  await second;
  assert.equal(box.checked,true);
  assert.equal(notices.length,1);
  assert.equal(notices[0].ok,false);
  ctx.qfNav.setAutoLaunch=async()=>{throw Error('closed');};
  ctx.qfNav.getAutoLaunch=async()=>null;
  await events.change();
  assert.equal(box.indeterminate,true);
  assert.equal(box.disabled,false);
});
test('both local control surfaces request a verified change through IPC',async()=>{
  for (const file of ['toolbar-preload.js','about-preload.js']){
    const s=load(file);
    assert.match(s,/setAutoLaunch:.*ipcRenderer\.invoke\('qf-autolaunch-set', on\)/);
  }
  assert.match(main,/(trustedHandle|ipcMain\.handle)\('qf-autolaunch-set'/);
});
