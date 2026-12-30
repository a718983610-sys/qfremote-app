'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {JSDOM}=require('jsdom');
function fixture(t,{current='device-A',intent=true}={}){
 const dom=new JSDOM('<span id="deskstatus">Disconnected</span><button id="other">Connect</button><button id="connectbutton1">Connect</button><button id="disconnectbutton1">Disconnect</button>',{url:'https://app.qfremote.top/console-engine/?node=device-A&viewmode=11',runScripts:'outside-only'});
 t.after(()=>dom.window.close());const w=dom.window;for(const el of w.document.querySelectorAll('*'))el.getBoundingClientRect=()=>({width:100,height:30});
 const calls=[];w.currentNode={_id:'node//'+current};w.desktop=null;w.connectDesktop=()=>calls.push(current);for(const id of ['other','connectbutton1'])w.document.getElementById(id).onclick=()=>calls.push(id);
 let clock=100000,next=0;const jobs=new Map(),module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../windows/watchdog.js'),'utf8'),{module,exports:module.exports,Date:{now:()=>clock},setTimeout:fn=>{jobs.set(++next,fn);return next;},clearTimeout:id=>jobs.delete(id),console});
 const wc={isDestroyed:()=>false,executeJavaScript:async s=>vm.runInContext(s,dom.getInternalVMContext())};
 let active=wc,desired=intent?{nodeId:'device-A',mode:'desktop',url:w.location.href}:null;
 const wd=module.exports.createWatchdog(()=>active,{pollMs:1,confirmScans:1,backoffStartMs:1,getIntent:()=>desired});
 async function step(){const entry=[...jobs][0];assert.ok(entry,'watchdog should schedule');jobs.delete(entry[0]);await entry[1]();await new Promise(setImmediate);}
 wd.start();t.after(()=>wd.stop());return{w,wd,wc,calls,step,jobs,time:v=>clock=v,setActive:v=>active=v,setIntent:v=>desired=v};
}
test('desktop watchdog never clicks an unrelated device list Connect button without an active session intent',async t=>{
 const f=fixture(t,{intent:false});await f.step();assert.deepEqual(f.calls,[]);
});
test('desktop watchdog never reconnects the stale currentNode instead of the original device',async t=>{
 const f=fixture(t,{current:'device-B'});await f.step();assert.deepEqual(f.calls,[]);
});
test('desktop watchdog reconnects the original redirector rather than the first matching button',async t=>{
 const f=fixture(t);await f.step();assert.deepEqual(f.calls,['device-A']);
 f.time(3700000);await f.step();assert.deepEqual(f.calls,['device-A','device-A']);
});
test('native explicit disconnect stops subsequent watchdog reconnects for that session',async t=>{
 const f=fixture(t);await f.step();f.calls.length=0;f.w.document.getElementById('disconnectbutton1').click();f.time(3700000);await f.step();assert.deepEqual(f.calls,[]);
});
test('a late detection result from a closed view cannot perform a reconnect in the replacement view',async t=>{
 const f=fixture(t);let finish;const evaluate=f.wc.executeJavaScript;let first=true;f.wc.executeJavaScript=s=>{if(first){first=false;return new Promise(r=>finish=r);}return evaluate(s);};
 const pending=f.step();await new Promise(setImmediate);f.setActive({isDestroyed:()=>false,executeJavaScript:async()=>{f.calls.push('new-view');return true;}});
 finish('disconnected');await pending;assert.deepEqual(f.calls,[]);
});
test('desktop watchdog can restart after stop and discards the stopped generation',async t=>{
 const f=fixture(t);f.wd.stop();assert.equal(f.jobs.size,0);f.wd.start();assert.ok(f.jobs.size>0);await f.step();assert.deepEqual(f.calls,['device-A']);
});
