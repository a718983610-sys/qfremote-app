'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
async function fixture(t,{current='device-A',channel='device-A',href='https://app.qfremote.top/console-engine/?node=device-A&qfm=frame',state=3}={}){
 const{loadApp}=await import('../webapp/tests/unit/load-app.mjs');const{w,run}=loadApp(t);let inserts=0;
 const field={value:'',focus(){}};w.terminalWindow={location:{href},currentNode:{_id:'node//'+current},terminal:{State:state,nodeid:'node//'+channel}};
 w.terminalDoc={querySelector:()=>field,execCommand:(action,ui,text)=>{field.value+=text;inserts++;return true;}};
 run("Sess.active=true;Sess.vm=12;Sess.kind='terminal';Sess.nodeid='device-A';Sess.frame={contentWindow:window.terminalWindow,contentDocument:window.terminalDoc};");
 return{run,inserts:()=>inserts};
}
for(const [name,config]of [
 ['old device',{current:'device-B',channel:'device-B'}],
 ['different frame document',{href:'https://app.qfremote.top/console-engine/?node=device-B&qfm=frame'}],
 ['closed terminal transport',{state:0}],
])test('terminal text cannot reach '+name,async t=>{
 const f=await fixture(t,config);assert.equal(f.run('sendTermText("private command")'),false);assert.equal(f.inserts(),0);
});
test('terminal on the original connected device remains usable without a health or receipt gate',async t=>{
 const f=await fixture(t);assert.equal(f.run('sendTermText("command")'),true);assert.equal(f.inserts(),1);
});
