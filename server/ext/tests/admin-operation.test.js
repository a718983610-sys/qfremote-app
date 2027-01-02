const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../server'),'utf8');
const fn=source.slice(source.indexOf('async function runMcdbOp('),source.indexOf('\nasync function runRenameOp'));
async function simulate(failure, inactive=false) {
  const calls=[], active={meshcentral:!inactive,'qfremote-healthcheck.timer':!inactive};
  const runCmd=async (file,args)=>{
    calls.push([file,...args]);
    if (file==='systemctl') {
      const [op,unit]=args;
      if(op==='is-active') return {code:active[unit]?0:3,stdout:active[unit]?'active':'inactive'};
      if (failure===op+':'+unit) return {code:1,stdout:'',stderr:'failed'};
      active[unit]=op==='start';
    }
    return {code:0,stdout:'done',stderr:''};
  };
  const ctx=vm.createContext({runCmd,probe8443:async()=>200,waitRecovered:async()=>failure==='probe'?0:200,log:()=>{},MCDB:'fake-db',MC_DATA_DIR:'unused',LEDGER_FILE:'unused',fs:{readdirSync:()=>[],existsSync:()=>false},path:require('node:path'),lastLine:s=>s});
  vm.runInContext(fn,ctx);
  const result=await ctx.runMcdbOp('freeze','fixture',{});
  return {result,calls};
}
for(const unit of ['meshcentral','qfremote-healthcheck.timer']) test('R01 failed stop prevents database operation: '+unit,async()=>{
 const {result,calls}=await simulate('stop:'+unit);
 assert.equal(result.ok,false); assert.equal(result.operationApplied,false);
 assert.equal(calls.some(c=>c[0]==='sudo'),false);
});
for(const failure of ['start:meshcentral','start:qfremote-healthcheck.timer','probe']) test('R01 recovery failure is distinct from completed database operation: '+failure,async()=>{
 const {result,calls}=await simulate(failure);
 assert.equal(result.ok,false);assert.equal(result.operationApplied,true);assert.equal(result.recoveryOk,false);
 assert.equal(calls.filter(c=>c[0]==='sudo').length,1);
});
test('R01 normal operation succeeds and initially stopped services stay stopped',async()=>{
 assert.equal((await simulate('')).result.ok,true);
 const {result,calls}=await simulate('',true);
 assert.equal(result.ok,true);
 assert.equal(calls.some(c=>c[0]==='systemctl'&&c[1]==='start'),false);
});
