'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=require('node:fs').readFileSync(require.resolve('../main.js'),'utf8');
const begin=source.indexOf('function desktopBindingSession()');
const end=source.indexOf('// 4e 路径登录不通知 LEA',begin);
assert.ok(begin>0&&end>begin);
function fixture(){
  const calls=[];
  const env={
    accountGeneration:1, settings:{auth:{}}, gateUsername:'demo', leaLastNotifiedAccount:'',leaBindingSession:null,
    require:key=>{assert.equal(key,'./lea-binding');return require('../lea-binding');},
    devicesMod:require('../devices'), currentGateUsername:()=>env.gateUsername,
    resolveOwnNodeId:async()=>'pc1', setTimeout:fn=>queueMicrotask(fn), bootLog(){},
    leaNotifyInternalAsync:async msg=>{
      calls.push(msg.cmd);
      return {ok:true,result:{binding_epoch:3,binding_state:'ACTIVE'}};
    },
    extRequest:async (method,url,body,options)=>{
      calls.push('rebind');
      assert.equal(method,'POST');assert.ok(url.endsWith('/devices/pc1/rebind'));
      assert.equal(body.account_id,'demo');assert.equal(body.binding_epoch,3);assert.equal(options.retries,0);
      return {status:200,json:{ticket:{account_id:'demo',device_id:'pc1',binding_epoch:3},
        revocations:{revoked_key_ids:[],generation:1,sync_signature:'fixture'}}};
    },
  };
  vm.runInNewContext(source.slice(begin,end),env);
  return {env,calls};
}
test('legacy desktop only marks a login complete after a matching ACTIVE receipt',async()=>{
  const {env,calls}=fixture();
  const first=env.notifyLeaLogin('demo');
  assert.equal((await env.notifyLeaLogin('demo')).reason,'already-in-flight');
  assert.equal((await first).bound,true);
  assert.equal(env.leaLastNotifiedAccount,'demo');
  assert.deepEqual(calls,['session.login_changed','rebind','keys.sync-revoked','binding.confirm']);
  await env.notifyLeaLogout();
  assert.equal(env.leaLastNotifiedAccount,'');
  assert.equal(calls.at(-1),'session.logout');
});
test('legacy desktop does not rebind after logout during an old device lookup',async()=>{
  const {env,calls}=fixture();
  let finish;
  env.resolveOwnNodeId=()=>new Promise(resolve=>{finish=resolve;});
  const pending=env.notifyLeaLogin('demo');
  await env.notifyLeaLogout();
  finish('pc1');
  assert.equal((await pending).reason,'identity-changed');
  assert.deepEqual(calls,['session.logout']);
});
test('the main process never uses synchronous child startup for LEA login or logout',()=>{
  const section=source.slice(source.indexOf('function leaNotifyInternalAsync('),end);
  assert.match(section,/\.execFile\(/);
  assert.doesNotMatch(section,/spawnSync|execFileSync|syncLockOwner/);
});
