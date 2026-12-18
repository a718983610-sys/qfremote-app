'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'touch5-assemble-'));
process.env.QFLIC_DIR=dir;
process.env.QFEXT_DATA_DIR=dir;
process.env.QFEXT_DIR=dir;
process.env.QFEXT_NO_LISTEN='1';
fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({version:1,accounts:{},keys:{},keyStrHashes:{}}));
const {createExtServer}=require('./server.js');
test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
const intent={account:'acct',device:'dev',session:'session',revision:'rev',action:'tap'};
const permitted=()=>true;
test('默认网关以及残缺装配无触控收件端口',()=>{
 assert.equal(createExtServer().beginTouchReceipt,undefined);
 assert.equal(createExtServer(undefined,undefined,{permits:permitted}).beginTouchReceipt,undefined);
});
test('实际服务工厂装配：错绑不消费，可信焦点只接受一次',()=>{
 const server=createExtServer(undefined,undefined,{permits:permitted,isTrusted:(_r,_p,_t,s)=>s.status==='applied'});
 const p=server.beginTouchReceipt(intent);
 const rec={...intent,id:p.id,status:'applied',editable:true};
 for(const key of ['account','device','session','revision','id'])assert.equal(p.consume({...rec,[key]:'other'}).state,'unverified');
 assert.deepEqual(p.consume(rec),{state:'applied',openKeyboard:true});
 assert.equal(p.consume(rec).state,'consumed');
 assert.notEqual(server.beginTouchReceipt(intent).id,p.id);
});
test('装配后撤权拒绝；两个剪贴板方向分别判断',()=>{
 let active=true;
 const server=createExtServer(undefined,undefined,{permits:s=>active&&s==='clipboard:read-host',isTrusted:permitted});
 for(const [action,result] of [['paste','unavailable'],['copy','applied']]){
   const i={...intent,action};const p=server.beginTouchReceipt(i);
   assert.equal(p.consume({...i,id:p.id,status:'applied'}).state,result);
 }
 const i={...intent,action:'copy'}; const p=server.beginTouchReceipt(i);active=false;
 assert.equal(p.consume({...i,id:p.id,status:'applied'}).state,'unavailable');
});
test('真实工厂的收件句柄按单调时钟到期',async()=>{
 const server=createExtServer(undefined,undefined,{permits:permitted,isTrusted:permitted});
 const p=server.beginTouchReceipt(intent);
 await new Promise(resolve=>setTimeout(resolve,4050));
 assert.equal(p.consume({...intent,id:p.id,status:'applied'}).state,'timeout');
 assert.equal(p.consume({...intent,id:p.id,status:'applied'}).state,'consumed');
});
