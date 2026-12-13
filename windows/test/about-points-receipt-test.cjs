'use strict';
// Run the actual read-only IPC callback; do not load Electron or contact a service.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const main = fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
const first = main.indexOf('function formatDaysUsed(');
const last = main.indexOf('// ---------- 许可全链',first);
assert.ok(first > 0 && last > first);

async function read(response) {
  let handle;
  const calls = [];
  vm.runInNewContext(main.slice(first,last), {
    svcUrls: { pointsApi:name=>'/points/api/'+name },
    extRequest:async(...args)=>{
      calls.push(args);
      if (response instanceof Error) throw response;
      return response;
    },
    trustedHandle:(name,fn)=>{assert.equal(name,'qf-points-me');handle=fn;},
    handleForceLogoutSignal:()=>calls.push('unexpected side effect')
  });
  const receipt = await handle();
  assert.deepEqual(calls,[['GET','/points/api/me',null]]);
  return receipt && {...receipt};
}
const me = json => read({status:200,json});
const zero = {points:0,displayText:'使用该软件已经0天'};
test('About only projects an explicit successful points receipt, not a rejected balance', async()=>{
  for (const denial of [{ok:false},{ok:undefined},{ok:1},{ok:'true'},{error:'not ready'},
    {forceLogout:true},{stale:true},{persisted:false},{persisted:'false'}]) {
    assert.equal(await me({ok:true,...zero,...denial}),null,JSON.stringify(denial));
  }
  for (const status of [0,204,401,500]) assert.equal(await read({status,json:{ok:true,...zero}}),null);
  assert.equal(await read(new Error('offline')),null);
});
test('About does not disclose other fields and keeps valid zero and fallback duration formats', async()=>{
  assert.deepEqual(await me({ok:true,...zero,persisted:true,forceLogout:false,user:'fixture',earn:{balance:17}}),zero);
  assert.deepEqual(await me({ok:true,score:12,daysUsed:367}),{points:12,displayText:'1 年 02 天'});
  assert.deepEqual(await me({ok:true,totalSeconds:86401}),{points:null,displayText:'1 天'});
  assert.deepEqual(await me({ok:true,points:0,durationText:'0 天'}),{points:0,displayText:'0 天'});
});
test('About rejects malformed numbers, never presenting an unknown duration as zero',async()=>{
  for (const number of [-1,1.25,Infinity,NaN,2**54,'2000']) {
    assert.equal(await me({ok:true,points:number,score:8,daysUsed:number,totalSeconds:number}),null);
    assert.deepEqual(await me({ok:true,points:42,daysUsed:number}),{points:42,displayText:null});
  }
});
