'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { createDeletionCoordinator } = require('../account-deletion/coordinator');
const { createGovernance, gradient } = require('../../forum/governance');
const { createLeaCore } = require('../lea/lea-core');
const owner = { user: 'fixture-owner', role: 'owner', source: 'management-session', recentPasswordVerified: true };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-w7-'));
function deletion() {
  let time = 1900000000000; let version = 1; let protectedTarget = false; let failStep; const called = [];
  const authority = { snapshot: async () => ({ stableId:'u-1', username:'fixture-user', version, protected: protectedTarget, ready:true, impact:{ sessions:2 } }) };
  for (const step of ['protect','revoke','settle','unlink','purge','reconcile']) authority[step] = async x => {
    called.push([step,x.idempotencyKey]); if (failStep === step) throw new Error('fixture outage');
    return { ok:true, receiptId:'receipt-'+step, count:2, retained:[], invariants:{activeLogin:0,activeTokens:0,activeRemote:0,activeShares:0,activeSlots:0,unjustifiedPersonalData:0,lostObligations:0,thirdPartyDamage:0},backupResurrectionBlocked:true };
  };
  authority.restore = async () => ({ ok:true, receiptId:'restore-receipt', oldAuthorizationRestored:false });
  const opts = {dir:tmp(),owner:owner.user,authority,now:()=>time};
  return { service:createDeletionCoordinator(opts), opts, called, time:v=>time+=v, version:()=>version++, protect:()=>protectedTarget=true, fail:v=>failStep=v };
}
const confirmation = p => ({ planId:p.planId, target:'u-1', confirmName:'fixture-user', reason:'synthetic test', authorityBasis:'fixture user request' });
for (const role of ['admin','support','reviewer','ai','api','user']) test('deletion denies '+role+' direct execution',async()=>{
  const d=deletion(); await assert.rejects(d.service.preflight({...owner,role},'u-1'),{code:'OWNER_ONLY'}); assert.equal(d.called.length,0);
});
test('deletion requires recent password and management session',async()=>{
  for(const patch of [{recentPasswordVerified:false},{source:'bearer-key'}]) await assert.rejects(deletion().service.preflight({...owner,...patch},'u-1'),{code:'OWNER_ONLY'});
});
test('protected target and missing mapping refuse before execution',async()=>{
  const d=deletion(); d.protect();await assert.rejects(d.service.preflight(owner,'u-1'),{code:'PROTECTED_OR_UNVERIFIED_TARGET'});
  const s=createDeletionCoordinator({dir:tmp(),owner:owner.user});await assert.rejects(s.preflight(owner,'u-1'),{code:'AUTHORITY_MAPPING_UNAVAILABLE'});
});
test('plan expiry, target substitution and snapshot changes refuse',async()=>{
  const d=deletion();const p=await d.service.preflight(owner,'u-1');
  await assert.rejects(d.service.confirm(owner,{...confirmation(p),confirmName:'other'}),{code:'SECOND_CONFIRMATION_REQUIRED'});
  await assert.rejects(d.service.confirm(owner,{...confirmation(p),target:'u-2'}),{code:'SECOND_CONFIRMATION_REQUIRED'});
  d.version();await assert.rejects(d.service.confirm(owner,confirmation(p)),{code:'PLAN_CHANGED'});
  d.time(300000);await assert.rejects(d.service.confirm(owner,confirmation(p)),{code:'PLAN_EXPIRED'});assert.equal(d.called.length,0);
});
test('one operation, real receipts, recovery then durable restart and close',async()=>{
  const d=deletion();const p=await d.service.preflight(owner,'u-1');const c=confirmation(p);const a=await d.service.confirm(owner,c);
  assert.equal(a.state,'RECOVERY_WINDOW');assert.equal(d.called.length,4);const b=await d.service.confirm(owner,c);assert.equal(b.operationId,a.operationId);assert.equal(d.called.length,4);
  d.time(7*86400000);const restarted=createDeletionCoordinator(d.opts);assert.equal((await restarted.execute(owner,a.operationId)).state,'CLOSED');assert.equal(d.called.length,6);
  await assert.rejects(restarted.restore(owner,a.operationId),{code:'RESTORE_FORBIDDEN'});
});
test('failure remains protected, retries do not repeat acknowledged steps',async()=>{
  const d=deletion();d.fail('unlink');const p=await d.service.preflight(owner,'u-1');await assert.rejects(d.service.confirm(owner,confirmation(p)));
  const a=await d.service.preflight(owner,'u-1');assert.equal(a.state,'PARTIAL_FAILURE');d.fail(null);const r=await d.service.execute(owner,a.operationId);assert.equal(r.state,'RECOVERY_WINDOW');assert.equal(d.called.filter(x=>x[0]==='protect').length,1);
});
test('restore never restores old authorization',async()=>{
  const d=deletion();const p=await d.service.preflight(owner,'u-1');const a=await d.service.confirm(owner,confirmation(p));assert.equal((await d.service.restore(owner,a.operationId)).state,'CANCELED');
});
test('unconfirmed module response cannot close deletion',async()=>{
  const d=deletion();d.opts.authority.revoke=async()=>({ok:true,count:123});const p=await d.service.preflight(owner,'u-1');await assert.rejects(d.service.confirm(owner,confirmation(p)),{code:'UNCONFIRMED_revoke'});
});
function forum(){const p={alice:{mute:{until:9999999999999,permanent:false},rejectEvents:[Date.now()]}};const posts={p1:{id:'p1',author:'alice',status:'rejected',body:'fixture'}};const appeals={};const events=[];return {p,posts,appeals,g:createGovernance({profiles:p,posts,replies:{},appeals,save:()=>{},audit:x=>events.push(x)}),events};}
test('forum delete all statuses preserves counters; unmute keeps account restrictions',()=>{
  const f=forum();f.p.alice.accountBad=true;const actor={user:'fixture-owner',role:'owner-session'};
  f.g.apply(actor,{action:'delete',type:'post',id:'p1',reason:'fixture'});assert.equal(f.posts.p1.deleted,true);assert.equal(f.p.alice.rejectEvents.length,1);
  f.g.apply(actor,{action:'unmute',user:'alice',reason:'fixture'});assert.equal(f.p.alice.accountBad,true);assert.equal(f.p.alice.rejectEvents.length,1);
});
test('forum appeals close with receipt, never reset counts or account bans',()=>{
  const f=forum(),a=f.g.appeal('alice',{reason:'fixture appeal',evidence:'fixture'});const actor={user:'fixture-owner',role:'owner-session'};
  const r=f.g.apply(actor,{action:'decide-appeal',appealId:a.id,decision:'approve',reason:'fixture decision'});assert.ok(r.receipt);assert.equal(f.appeals[a.id].state,'executed');assert.equal(f.p.alice.rejectEvents.length,1);
  assert.throws(()=>f.g.apply(actor,{action:'correct-rejection',reason:'fixture'}),{code:'REJECTION_IDENTITY_REQUIRED'});
});
test('forum ordinary administrators cannot use owner capability',()=>{assert.throws(()=>forum().g.apply({user:'fixture',role:'admin'},{action:'delete',reason:'x'}),{code:'OWNER_ONLY'});});
test('official gradient requires manual review, content rules remain rejected',()=>{
  const p={mute:{until:null,permanent:false}};gradient(p,8,Date.now(),true);assert.equal(p.mute.permanent,false);assert.equal(p.manualGradientReview.state,'PENDING');
  const q={mute:{until:null,permanent:false}};gradient(q,8,Date.now(),false);assert.equal(q.mute.permanent,true);
});
function lea(eligibility=()=>({eligible:true,safe:true})){
  const dir=tmp();const core=createLeaCore({dir,allowEphemeralSigning:true,enableSweeps:false,selfServiceAuthorization:true,accountEligibility:eligibility});return {dir,core};
}
const DEV='node-w7-fixture-1';
test('LEA new eligible account generates without grant or binding, no clear secret on disk',()=>{
  const {core,dir}=lea();const k=core.generateKey('alice',{expires_in_days:30});assert.equal(k.record.scope_mode,'current');assert.equal(k.record.device_scope,null);assert.ok(!fs.readFileSync(path.join(dir,'keys.json'),'utf8').includes(k.key));
});
test('LEA explicit future scope authorizes only current lawful ownership',()=>{
  const {core}=lea();const k=core.generateKey('alice',{expires_in_days:30,confirmFutureDevices:true});core.recordBinding(DEV,'alice','fixture');const ctx={key:core.findKeyById(k.record.key_id),deviceId:DEV,command:'sys.info'};assert.equal(core.admit(ctx).ok,true);
  core.recordBinding(DEV,'bob','fixture');assert.equal(core.admit(ctx).ok,false);
});
test('LEA current scope excludes future devices',()=>{
  const {core}=lea();const k=core.generateKey('alice',{expires_in_days:30});core.recordBinding(DEV,'alice','fixture');assert.equal(core.admit({key:core.findKeyById(k.record.key_id),deviceId:DEV,command:'sys.info'}).ok,false);
});
test('LEA revoked key stays dead after account restore and a new key',()=>{
  const {core}=lea();core.recordBinding(DEV,'alice','fixture');const k=core.generateKey('alice',{device_scope:DEV,expires_in_days:30});const old=core.findKeyById(k.record.key_id);
  core.revokeKey(k.record.key_id,'alice','fixture');core.revokeGrant('alice','fixture');core.grantMuse('alice','fixture');const fresh=core.generateKey('alice',{device_scope:DEV,expires_in_days:30});assert.notEqual(k.key,fresh.key);assert.equal(core.admit({key:old,deviceId:DEV,command:'sys.info'}).ok,false);
});
test('LEA account revocation blocks generation without automatic regrant',()=>{
  const {core}=lea();core.generateKey('alice',{expires_in_days:30});core.revokeGrant('alice','fixture');assert.throws(()=>core.generateKey('alice',{expires_in_days:30}),{code:'QFR_GRANT_REVOKED'});
});
test('LEA denies missing authority, unknown scope, implicit dangerous/permanent',()=>{
  assert.throws(()=>lea(()=>null).core.generateKey('alice',{expires_in_days:30}),{code:'QFR_ACCOUNT_RESTRICTED'});
  const {core}=lea();assert.throws(()=>core.generateKey('alice',{scopes:['owner.delete'],expires_in_days:30}),{code:'VALIDATION'});assert.throws(()=>core.generateKey('alice',{scopes:['muse.execute.dangerous'],expires_in_days:30}),{code:'QFR_SCOPE_DENIED'});assert.throws(()=>core.generateKey('alice',{}),{code:'VALIDATION'});
});
test('LEA corrupt authorization store fails closed',()=>{
  const {core,dir}=lea();fs.writeFileSync(path.join(dir,'grants.json'),'{bad');assert.throws(()=>core.generateKey('alice',{expires_in_days:30}),{code:'QFR_VISIBILITY_UNAVAILABLE'});
});
test('owner native workbench renders valid script and is reachable by hash',()=>{
  const html=require('../page').adminPageHtml();assert.ok(html.includes('data-view="w7"'));assert.ok(html.includes("'w7': 'w7'"));for(const script of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g))new (require('vm').Script)(script[1]);
});
test('LEA current safety change denies an already issued key at runtime',()=>{
  let safe=true;const {core}=lea(()=>({eligible:true,safe}));core.recordBinding(DEV,'alice','fixture');const k=core.generateKey('alice',{device_scope:DEV,expires_in_days:30});const ctx={key:core.findKeyById(k.record.key_id),deviceId:DEV,command:'sys.info'};assert.equal(core.admit(ctx).ok,true);safe=false;assert.equal(core.admit(ctx).ok,false);
});
test('LEA dangerous selection is explicit and does not grant unknown admin commands',()=>{
  const {core}=lea();core.recordBinding(DEV,'alice','fixture');const k=core.generateKey('alice',{device_scope:DEV,expires_in_days:30,scopes:['muse.execute','muse.execute.dangerous'],confirmDangerous:true});assert.equal(core.admit({key:core.findKeyById(k.record.key_id),deviceId:DEV,command:'admin.delete-account'}).ok,false);
});
