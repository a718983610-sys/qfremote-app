'use strict';
// Integration test against packaged local fixture pages only. Run with Electron.
const {app, BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
const {createWatchdog}=require('../watchdog');

async function until(check) {
  const until=Date.now()+6000;
  while (Date.now()<until) {
    if (await check()) return;
    await delay(40);
  }
  throw new Error('fixture transition timed out');
}

app.whenReady().then(async()=>{
  const win=new BrowserWindow({width:760,height:540,show:false,webPreferences:{partition:'watchdog-fixture',backgroundThrottling:false}});
  const wc=win.webContents;
  const read=script=>wc.executeJavaScript(script);
  // Chromium and Node give file: different origins. Exercise production HTTPS
  // origin checks against an in-memory response without any outgoing requests.
  const page=fs.readFileSync(path.join(__dirname,'fixture-session.html'));
  wc.session.protocol.handle('https',()=>new Response(page,{headers:{'Content-Type':'text/html; charset=utf-8'}}));
  const load=node=>win.loadURL('https://unit.invalid/?node='+encodeURIComponent(node)+'&viewmode=11');
  await load('fixture-node');
  const target={nodeId:'fixture-node',url:wc.getURL()};
  const statuses=[];
  let hook, guard;
  const retry=createWatchdog(()=>wc,{
    target:()=>target, persistentNetwork:true, pollMs:60,confirmScans:2,
    backoffStartMs:200,backoffMaxMs:600,
    onStatus:s=>statuses.push(s),
    onBeforeReconnect:()=>hook?.()
  });
  try {
    retry.start();
    await until(()=>statuses.includes('ok'));
    assert.equal(await read('window.__clicks'),1);
    await read(`(() => {
      const el=document.createElement('button');
      el.id='disc'; el.textContent='Disconnect';
      el.addEventListener('click',event=>{
        window.didDisconnect=event.isTrusted;
        document.getElementById('deskstatus').textContent='已断开';
        document.getElementById('btn').style.display='';
        el.remove();
        delete window.desktop;
      });
      document.body.appendChild(el);
    })()`);
    win.show();wc.focus();
    const pos=await read(`(()=>{const b=document.getElementById('disc').getBoundingClientRect();
      return {x:Math.ceil(b.left+4),y:Math.ceil(b.top+4)};})()`);
    for (const type of ['mouseDown','mouseUp']) wc.sendInputEvent({type,...pos,button:'left',clickCount:1});
    await until(()=>read('window.didDisconnect===true'));
    await until(()=>retry.getAttemptInfo().cancelled);
    await delay(450);
    assert.equal(await read('window.__clicks'),1);
    await load('other');
    retry.reset();
    await delay(450);
    assert.equal(await read('window.__clicks'),0);
    await load('fixture-node');
    hook=async()=>{
      hook=null;
      await read(`document.body.insertAdjacentHTML('beforeend','<input type="password" hidden><input type="password">')`);
      return {proceed:true};
    };
    retry.reset();
    await until(()=>statuses.includes('reconnect-stopped'));
    assert.equal(await read('window.__clicks'),0);
    await load('fixture-node');
    let pending=false;
    hook=()=>new Promise(resolve=>{guard=resolve;pending=true;});
    retry.reset();
    await until(()=>pending);
    await load('fixture-node');
    guard({proceed:true});
    await delay(95);
    retry.cancel();
    assert.equal(await read('window.__clicks'),0);
    console.log(JSON.stringify({passed:true,recoveries:statuses.filter(s=>s==='ok').length,
      manualDisconnect:true,wrongDeviceClicks:0,loginClicks:0,reloadedDocumentClicks:0}));
  } finally {
    guard?.({stop:true});
    retry.stop();
    win.destroy();
  }
}).then(()=>app.exit(0),error=>{ console.error(error);app.exit(1); });
