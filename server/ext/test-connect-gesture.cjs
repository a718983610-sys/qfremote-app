'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
async function setup(t){
 const{loadApp}=await import('../webapp/tests/unit/load-app.mjs');const{w,run}=loadApp(t);
 const timers=new Map();let next=1;w.setTimeout=fn=>{const id=next++;timers.set(id,fn);return id;};w.clearTimeout=id=>timers.delete(id);
 const doc=w.document.implementation.createHTMLDocument('engine'),canvas=doc.createElement('canvas');canvas.id='Desk';doc.body.append(canvas);
 const calls=[];const desktop={State:3,nodeid:'node//device-A',m:{KeyAction:{DOWN:1,UP:2,NONE:0},SendMouseMsg:(a,e)=>calls.push([a,e.pageX,e.pageY])}};
 const engine={location:{href:'https://app.qfremote.top/console-engine/?node=device-A&qfm=frame'},currentNode:{_id:'node//device-A'},desktop};
 w.engine=engine;w.engineDoc=doc;
 run("Sess.active=true;Sess.gen=10;Sess.nodeid='device-A';Sess.vm=11;Sess.kind='desktop';Sess.frame={contentWindow:window.engine,contentDocument:window.engineDoc};attachDeskGestures(window.engineDoc,window.engine);");
 function touch(type){const e=new w.Event(type,{bubbles:true,cancelable:true});Object.defineProperty(e,'touches',{value:type==='touchend'?[]:[{pageX:50,pageY:60,clientX:50,clientY:60}]});canvas.dispatchEvent(e);}
 const drain=()=>{for(const[id,fn]of [...timers]){timers.delete(id);fn();}};
 return{w,run,engine,calls,touch,drain,desktop};
}
for(const mode of ['disconnect','other-device','replaced-channel','generation','control-revoked'])test('a pending touch cannot outlive its input owner: '+mode,async t=>{
 const f=await setup(t);f.touch('touchstart');f.touch('touchend');
 if(mode==='disconnect')f.run('Sess.active=false;Sess.frame=null;');
 if(mode==='other-device'){f.engine.currentNode._id='node//device-B';f.engine.desktop.nodeid='node//device-B';}
 if(mode==='replaced-channel')f.engine.desktop={...f.desktop,m:{...f.desktop.m}};
 if(mode==='generation')f.run('Sess.gen++;');
 if(mode==='control-revoked')f.engine.desktop.m.stopInput=true;
 f.drain();assert.deepEqual(f.calls,[]);
});
test('a current touch dispatches one complete click with no receipt or health prerequisite',async t=>{
 const f=await setup(t);f.touch('touchstart');f.touch('touchend');f.drain();assert.deepEqual(f.calls,[[1,50,60],[2,50,60]]);
});
