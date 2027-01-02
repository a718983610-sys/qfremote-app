const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const file=path.join(__dirname,'../lib/core/session_stage.dart');
const source=fs.readFileSync(file,'utf8').match(/const String kSessionStateJs = r'''([\s\S]*?)''';/)[1];
test('A01 actual Dart injected probe parses and consumes the versioned snapshot',()=>{
 new vm.Script(source);
 const ctx=vm.createContext({window:{qfSessionSnapshot:()=>({version:1,sessState:'connecting',frameExists:true,frameReady:true})},requestAnimationFrame:()=>{}});
 assert.equal(JSON.parse(vm.runInContext(source,ctx)).sessState,'connecting');
 ctx.window.qfSessionSnapshot=()=>({version:1,sessState:'connected'});
 assert.equal(JSON.parse(vm.runInContext(source,ctx)).sessState,'connected');
});
test('A01 legacy fallback remains parseable if optional globals or frame access are unavailable',()=>{
 const ctx=vm.createContext({window:{},requestAnimationFrame:()=>{},document:{querySelector:()=>null}});
 assert.equal(JSON.parse(vm.runInContext(source,ctx)).frameExists,false);
});
