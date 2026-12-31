'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
async function fixture(t){
 const{loadApp}=await import('../webapp/tests/unit/load-app.mjs');const{w,run}=loadApp(t);
 let release;Object.defineProperty(w.navigator,'clipboard',{value:{readText:()=>new Promise(r=>release=r)}});
 w.messages=[];w.sent=[];w.engine={location:{href:'https://app.qfremote.top/console-engine/?node=device-A&qfm=frame'},currentNode:{_id:'node//device-A'},desktop:{State:3,nodeid:'node//device-A',m:{setClipboard:text=>w.sent.push(['clip',text])}},showDeskTypeEx:text=>w.sent.push(['text',text])};
 run("Sess.active=true;Sess.gen=5;Sess.kind='desktop';Sess.nodeid='device-A';Sess.vm=11;Sess.frame={contentWindow:window.engine};const view=document.getElementById('view');view.innerHTML=sessionMarkup('Computer','desktop');Sess.root=document.getElementById('qfViewer');toast=txt=>window.messages.push(txt);wireSession(view);");
 return{w,run,release:txt=>release(txt),paste:()=>w.document.getElementById('qfPasteBtn').onclick()};
}
test('an explicit failure returned by an engine hook is never converted to success',async t=>{
 const f=await fixture(t);f.w.engine.showDeskTypeEx=()=>false;f.w.engine.desktop.m.setClipboard=()=>false;
 assert.equal(f.run('sendDeskText("test")'),false);assert.equal(f.run('setDeskClipboard("test")'),false);
});
