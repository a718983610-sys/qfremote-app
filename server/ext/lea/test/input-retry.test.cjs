'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {fixture,device} = require('./ai-session-fixture.cjs');

test('a changed target cannot read a cached click or a cached batch', async t => {
  const {issue,call,exec,state,core} = fixture(t);
  const {key,key_id} = await issue();
  const a = 'click-target', b = 'batch-target';
  const click = {command:'ui.click',params:{target:{x:1,y:1}}};
  assert.equal((await exec(key,{idem:a})).status,200);
  const batch = (device_id,steps) => call('/batches',{key,idem:b,body:{device_id,steps}});
  assert.equal((await batch(device,[click])).status,200);
  assert.equal((await exec(key,{idem:a,body:{...click,device_id:'another-device'}})).status,409);
  assert.equal((await batch('another-device',[click])).status,409);
  assert.equal((await batch('node//'+device,[click])).json.duplicate,true);
  assert.equal(state.sent.length,2);
  assert.equal(core.findKeyById(key_id).quota_used,2);
});

test('a malformed later step never lets the first click through', async t => {
  const {issue,call,state} = fixture(t);
  const {key} = await issue();
  const first = {command:'ui.click',params:{target:{x:2,y:1}}};
  for (const bad of [null, {command:'constructor'}, {command:'ui.typo'}]) {
    const response=await call('/batches',{key,body:{device_id:device,steps:[first,bad]}});
    assert.equal(response.status,400);
    assert.deepEqual(state.sent,[]);
  }
});

test('a lost result, cancellation, or an interrupted batch cannot resubmit input or consume extra quota', async t => {
  const {issue,call,exec,state,core} = fixture(t);
  const {key,key_id} = await issue();
  const idem = 'unknown-click', batchId = 'unknown-batch';
  const batch = (x=1) => call('/batches',{key,idem:batchId,body:{device_id:device,steps:[
    {command:'ui.click',params:{target:{x,y:1}}}
  ]}});
  assert.equal((await exec(key,{idem})).status,200);
  assert.equal((await batch()).status,200);
  const ns = core.IDEM_NS;
  function setStatus(name,id,status) {
    const entry=core.idemLookup('alice',key_id,id,ns[name]);
    core.idemRecord('alice',key_id,id,{...entry,status,result:undefined},ns[name]);
    core.updateJob(entry.job_id,{status});
  }
  for (const status of ['UNKNOWN','CANCELLED','TIMED_OUT']) {
    setStatus('EXEC',idem,status);
    setStatus('BATCH',batchId,status);
    assert.equal((await exec(key,{idem})).status,409);
    assert.equal((await batch(2)).status,409);
    assert.equal((await batch()).status,409);
  }
  assert.equal(state.sent.length,2);
  assert.equal(core.findKeyById(key_id).quota_used,2);
});

test('cached responses still honor permission changes and a newer account binding', async t => {
  const {issue,exec,call,core,state} = fixture(t);
  const {key} = await issue();
  const idem = 'permissions-after-click';
  assert.equal((await exec(key,{idem})).status,200);
  await call('/permissions',{body:{items:{mouse:false}}});
  assert.equal((await exec(key,{idem})).status,403);
  await call('/permissions',{body:{items:{mouse:true}}});
  assert.equal((await exec(key,{idem})).json.duplicate,true);
  core.recordBinding(device,'bob','switch-owner');
  const denied=await exec(key,{idem});
  assert.ok([401,403,409].includes(denied.status));
  assert.equal(denied.json.result,undefined);
  assert.equal(state.sent.length,1);
});

test('an orphaned retained step stops the entire batch without a partial click', async t => {
  const {issue,call,core,state} = fixture(t);
  const {key,key_id} = await issue();
  const idem = 'orphan-step';
  const steps = [{command:'ui.click',params:{target:{x:1,y:1}}},{command:'sys.info',params:{}}];
  const digest = require('node:crypto').createHash('sha256').update(JSON.stringify(steps[1])).digest('hex');
  core.idemRecord('alice',key_id,idem+'-2-'+digest.slice(0,12),{
    job_id:'job_before_restart',status:'UNKNOWN',step_fp:digest,
  },core.IDEM_NS.STEP);
  const response = await call('/batches',{key,idem,body:{device_id:device,steps}});
  assert.equal(response.status,409);
  assert.equal(response.json.code,'QFR_LEA_EXECUTION_UNKNOWN');
  assert.deepEqual(state.sent,[]);
  assert.equal(core.findKeyById(key_id).quota_used,0);
});
