'use strict';
// Use the real sandboxed session bar and IPC bridge with synthetic display data.
const {app,BrowserWindow,ipcMain}=require('electron');
const {setTimeout:delay}=require('node:timers/promises');
const assert=require('node:assert/strict');
const path=require('node:path');

app.whenReady().then(async()=>{
  const actions=[],errors=[];
  const win=new BrowserWindow({show:false,useContentSize:true,width:760,height:90,webPreferences:{
    preload:path.join(__dirname,'..','session-bar-preload.js'),contextIsolation:true,
    sandbox:true,backgroundThrottling:false
  }});
  const wc=win.webContents;
  wc.on('preload-error',(_e,_file,error)=>errors.push(error.message));
  ipcMain.on('qf-sessionbar-back',(event,...args)=>{if(event.sender===wc)actions.push(args);});
  await win.loadFile(path.join(__dirname,'..','session-bar.html'));
  await wc.executeJavaScript('document.fonts.ready.then(()=>true)');
  const state=(barId,background,extra={})=>wc.send('qf-sessionbar-state',{
    title:'设备一'.repeat(45),mode:'远程桌面',state:'connected',background,barId,...extra});
  const sample=async()=>{
    await delay(75);
    return wc.executeJavaScript(`(()=>{
      const el=k=>document.getElementById(k), r=k=>el(k).getBoundingClientRect();
      const ids=['summary','resume','back'];
      return {ready:!!window.qfSessionBar,resume:r('resume').width>0,
        label:el('summary').textContent,close:el('back').textContent,
        inside:ids.every(k=>r(k).left>=0 && r(k).right<=innerWidth && r(k).height<=40),
        separated:r('summary').right<=r('resume').left && r('resume').right<=r('back').left};
    })()`);
  };
  try {
    assert.deepEqual(errors,[]);
    for (const width of [960,580,420]){
      win.setContentSize(width,40);state(2,true);
      const display=await sample();
      assert.equal(display.label,'后台会话 · 已连接');
      assert.ok(display.ready && display.resume && display.close==='断开会话' && display.inside && display.separated,
        JSON.stringify({width,display}));
    }
    await wc.executeJavaScript("document.getElementById('resume').click()");
    state(3,true,{state:'lost'});
    const lost=await sample();
    assert.equal(lost.label,'后台会话 · 连接已断开');
    await wc.executeJavaScript("document.getElementById('back').click()");
    state(4,false);
    const foreground=await sample();
    assert.equal(foreground.resume,false);
    assert.equal(foreground.close,'断开并返回');
    assert.deepEqual(actions,[['resume',2],['close',3]]);
    console.log(JSON.stringify({pass:true,widths:[960,580,420],actions,foreground:foreground.close,errors}));
  } finally {win.destroy();}
}).then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
