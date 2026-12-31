'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const leaLoginRetry = require('../lea-login-retry');
const devicesMod = require('../devices');
const leaStatus = require('../lea-status');

const source = fs.readFileSync(require.resolve('../main.js'), 'utf8');
const login = source.slice(source.indexOf('async function getLeaCurrentIdentityForRetry()'),
  source.indexOf('async function notifyLeaLogout()'));
const device = 'TESTDEVICE123456';
function harness() {
  const calls = [], log = [];
  const obj = {
    account:'alice', currentGateUsername:()=>obj.account, settings:{auth:{}},
    require:key=>key==='./lea-binding'?require('../lea-binding'):require(key),deviceCodeStore:{ensure:()=> 'local-only-pc-fixture'},
    IS_TEST:false, leaLoginRetry, devicesMod, leaStatus,
    leaLastNotifiedAccount:'', leaBindingSession:null, accountGeneration:1, leaLoginGeneration:0,
    leaLoginDeviceIdCache:'', leaLoginRetryInstance:null, leaLoginSessionCache:1, leaLoginSidCache:'S-1-5-21',
    setTimeout:fn=>queueMicrotask(fn),
    resolveOwnNodeId:async()=>device,
    queryLeaSessionState:async()=>({state:'active'}), queryLeaUserSid:async()=>obj.leaLoginSidCache,
    extRequest:async(_method, url,body)=>{
      if (url.endsWith('/login-attestation')) {
        calls.push('proof');
        return {status:200,json:{account_id:'alice',device_id:device,signature:'test-only',key_id:'k1',
          version:'v1',issued_at:1,expires_at:2}};
      }
      calls.push('rebind');
      obj.registration=body;
      return {status:200,json:{ticket:{account_id:'alice',device_id:device,binding_epoch:3},
        revocations:{revoked_key_ids:[],generation:1,sync_signature:'test-only'}}};
    },
    leaClientExePath:()=>'', bootLog:event=>log.push(event),
    leaNotifyInternalAsync:async ({cmd})=>{
      calls.push(cmd);
      if (cmd==='lea.status') return {ok:true,result:{last_command:'session.login_changed',last_result:'ok',
        last_command_at:Math.floor(Date.now()/1000),device_id:device,account_id:'alice',binding_epoch:3}};
      if (cmd==='session.login_changed' && obj.timeout) return {ok:false,reason:'timeout'};
      if (cmd===obj.reject) return {ok:false,code:'rejected'};
      return {ok:true,result:{binding_epoch:3,binding_state:'ACTIVE'}};
    },
    syncLockOwner:async()=>{}, maybeRenewSelfBind:async()=>{},
  };
  vm.runInNewContext(login, obj);
  return {obj,calls,log};
}

test('a duplicate login and delayed node registration issue one notice, one successful binding', async()=>{
  const {obj,calls,log}=harness();
  let lookup=0;
  obj.resolveOwnNodeId=async()=>++lookup>1?'node//'+device:null;
  const running=obj.notifyLeaLogin('alice');
  assert.equal((await obj.notifyLeaLogin('alice')).reason,'already-in-flight');
  assert.equal((await running).bound,true);
  assert.deepEqual(calls,['proof','session.login_changed','rebind','keys.sync-revoked','binding.confirm']);
  assert.equal(obj.registration.license_pc_hash,require('node:crypto').createHash('sha256').update('local-only-pc-fixture').digest('hex'));
  assert.equal(JSON.stringify(obj.registration).includes('local-only-pc-fixture'),false);
  assert.equal(log.filter(e=>e==='lea.login-notify-ok').length,1);
  assert.equal(obj.leaLoginRetryInstance.getState(),leaLoginRetry.STATES.DONE);
  assert.equal((await obj.notifyLeaLogin('alice')).reason,'skip');
});

test('a confirmed login timeout recovers the epoch and retries only a lost response to rebind', async()=>{
  const {obj,calls}=harness();
  obj.timeout=true;
  const send=obj.extRequest;
  let attempts=0;
  obj.extRequest=async (...args)=>args[1].endsWith('/rebind') && !attempts++ ? {status:0} : send(...args);
  assert.equal((await obj.notifyLeaLogin('alice')).bound,true);
  assert.equal(attempts,2);
  assert.deepEqual(calls,['proof','session.login_changed','lea.status','rebind','keys.sync-revoked','binding.confirm']);
});

test('a status from a different host cannot confirm a timed-out login', async()=>{
  const {obj,calls}=harness();
  obj.timeout=true;
  const ipc=obj.leaNotifyInternalAsync;
  obj.leaNotifyInternalAsync=async msg=>{
    const r=await ipc(msg);
    if (msg.cmd==='lea.status') r.result.device_id='other-host';
    return r;
  };
  assert.equal((await obj.notifyLeaLogin('alice')).reason,'unknown-outcome');
  assert.deepEqual(calls,['proof','session.login_changed','lea.status']);
});

for (const reject of ['keys.sync-revoked','binding.confirm']) {
  test('host rejection at '+reject+' cannot be reported as success', async()=>{
    const {obj,calls,log}=harness();
    obj.reject=reject;
    assert.equal((await obj.notifyLeaLogin('alice')).reason,'binding-unconfirmed');
    assert.equal(calls.at(-1),reject);
    assert.equal(log.includes('lea.login-notify-ok'),false);
    assert.equal(obj.leaLoginRetryInstance.getState(),leaLoginRetry.STATES.CANCELLED);
    assert.equal((await obj.notifyLeaLogin('alice')).reason,'binding-unconfirmed');
    assert.equal(obj.leaLastNotifiedAccount,'');
    assert.equal(obj.leaBindingSession.phase(),'rejected');
    assert.equal(calls.filter(x=>x==='session.login_changed').length,1);
  });
}

test('manual logout during rebind cancels downstream work', async()=>{
  const {obj,calls}=harness();
  const send=obj.extRequest;
  obj.extRequest=async (...args)=>{
    if (args[1].endsWith('/rebind')) obj.settings.auth.manualLogout=true;
    return send(...args);
  };
  assert.equal((await obj.notifyLeaLogin('alice')).reason,'identity-changed');
  assert.equal(calls.at(-1),'rebind');
});

test('a sustained registration outage can resume at the accepted epoch without a second login',async()=>{
  const {obj,calls}=harness();
  let offline=true;
  const original=obj.extRequest;
  obj.extRequest=async (...args)=>args[1].endsWith('/rebind') && offline ? {status:503} : original(...args);
  const first=await obj.notifyLeaLogin('alice');
  assert.equal(first.ok,false);
  assert.equal(obj.leaLastNotifiedAccount,'');
  offline=false;
  const recovered=await obj.notifyLeaLogin('alice');
  assert.equal(recovered.bound,true);
  assert.equal(calls.filter(x=>x==='session.login_changed').length,1);
  assert.equal(calls.filter(x=>x==='binding.confirm').length,1);
});

test('a late confirmation does not write the lock owner from a login',async()=>{
  const {obj}=harness();
  let changed=0;
  obj.syncLockOwner=async()=>{changed++};
  const result=await obj.notifyLeaLogin('alice');
  assert.equal(result.bound,true);
  assert.equal(changed,0);
});

test('the signed login proof must match both the device and the account before a local notice', async()=>{
  for (const mismatch of [{account_id:'different'}, {device_id:'other-host'}]) {
    const {obj,calls}=harness();
    const send=obj.extRequest;
    obj.extRequest=async(...args)=>{
      const r=await send(...args);
      if (args[1].endsWith('/login-attestation')) Object.assign(r.json,mismatch);
      return r;
    };
    assert.equal((await obj.notifyLeaLogin('alice')).ok,false);
    assert.deepEqual(calls,['proof']);
    assert.equal(obj.leaBindingSession.phase(),'rejected');
  }
});
