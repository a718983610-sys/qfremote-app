'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../../android-app/lib/core/session_stage.dart'),'utf8');
const script=source.match(/const String kSessionStateJs = r'''([\s\S]*?)''';/)[1];
function read(state){
 const ctx={JSON,requestAnimationFrame:()=>{},document:{querySelector:()=>null}};
 ctx.window=ctx;vm.createContext(ctx);vm.runInContext("const QF_PRE={ready:true,frame:{contentDocument:{querySelector:()=>null}}};const Sess={state:"+JSON.stringify(state)+"};",ctx);
 return JSON.parse(vm.runInContext(script,ctx));
}
test('the shipped mobile observation script is executable JavaScript',()=>{assert.doesNotThrow(()=>new vm.Script(script));});
test('mobile reads the actual lexical session and warm frame instead of nonexistent window aliases',()=>{
 const r=read('lost');assert.equal(r.sessState,'lost');assert.equal(r.frameExists,true);assert.equal(r.frameReady,true);
});
test('mobile observation reports lack of picture without declaring host execution or remote frame rate',()=>{
 const r=read('connecting');assert.equal(r.sessState,'connecting');assert.equal(r.canvasW,0);assert.equal(r.canvasH,0);assert.equal(r.hostExecuted,undefined);
});
