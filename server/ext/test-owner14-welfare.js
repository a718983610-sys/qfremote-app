'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLicenseCore } = require('./license-core');
const { newRecord, ensureEarn } = require('./points-core');
const { settleWelfare } = require('./points-welfare-settlement');
const now = Date.UTC(2026, 11, 12);
const username = 'welfare-fixture@example.invalid';

function fixture({ balance = 800 } = {}) {
  let rec = newRecord(now);
  ensureEarn(rec, now).balance = balance;
  let commits=0, issues=0, parentError=null, failAt=0, lookupError=false, failIssue=false;
  const keys=new Map();
  function run(request={}) {
    const opts={
      now,username,plan:'d1',cost:200,planName:'1 day',get:()=>rec,
      commit:(draft)=>{
        commits++;
        if(commits===failAt) throw new Error('fixture write refused');
        rec=structuredClone(draft);
      },
      lookup:(id)=>{
        if(lookupError) throw new Error('fixture authoritative read unavailable');
        return keys.get(id)||null;
      },
      issue:(id)=>{
        issues++;
        if(failIssue) throw new Error('fixture grant refused before commit');
        assert.equal(rec.welfarePending.id,id);
        const k={id:'fixture-key',str:'fixture-secret',plan:'d1',planName:'1 day',source:'points',username,welfareRedemptionId:id,lifecycle:'unactivated'};
        keys.set(id,k); return k;
      },
      mask:()=> 'fixture-mask', ...request,
    };
    return settleWelfare(opts);
  }
  return {run,record:()=>rec, read:()=>({commits,issues,keys:keys.size}),
    failCommitAt:(n)=>{failAt=n;}, failKey:()=>{failIssue=true;}, failLookup:(v)=>{lookupError=v;},
    setRecord:(v)=>{rec=v;}, keys};
}

test('insufficient points do not write or issue', ()=>{
  const f=fixture({balance:199});
  assert.equal(f.run().code,'INSUFFICIENT');
  assert.deepEqual(f.read(),{commits:0,issues:0,keys:0});
});
test('initial debit persistence failure does not issue or change points', ()=>{
  const f=fixture(); f.failCommitAt(1);
  assert.equal(f.run().code,'WELFARE_UNAVAILABLE');
  assert.equal(f.record().earn.balance,800);
  assert.deepEqual(f.read(),{commits:1,issues:0,keys:0});
});
test('successful grant commits debit and returns only masked key', ()=>{
  const f=fixture(); const result=f.run();
  assert.equal(result.ok,true); assert.equal(result.balance,600);
  assert.equal(result.maskedKey,'fixture-mask'); assert.equal(result.str,undefined);
  assert.deepEqual(f.read(),{commits:2,issues:1,keys:1});
  assert.equal(f.record().welfarePending,undefined);
});
test('known failed issuance refunds original debit and records same transaction', ()=>{
  const f=fixture();f.failKey();const result=f.run();
  assert.equal(result.code,'WELFARE_REFUNDED'); assert.equal(result.balance,800);
  const [debit, refund]=f.record().earn.ledger;
  assert.equal(refund.welfareId,debit.welfareId); assert.equal(refund.delta,200);
  assert.equal(refund.kind,'welfare_refund'); assert.equal(f.record().welfarePending,undefined);
});
test('refund write failure keeps pending; later reconciliation refunds once without issuing again', ()=>{
  const f=fixture();f.failKey();f.failCommitAt(2);
  assert.equal(f.run().code,'WELFARE_PENDING'); assert.equal(f.record().earn.balance,600);
  assert.equal(f.run().code,'WELFARE_REFUNDED'); assert.equal(f.record().earn.balance,800);
  assert.equal(f.read().issues,1);
});
test('settlement write failure after successful issue reconciles the same charged grant', ()=>{
  const f=fixture();f.failCommitAt(2);
  assert.equal(f.run().code,'WELFARE_PENDING');
  const r=f.run({plan:'d7',cost:500});
  assert.equal(r.ok,true); assert.equal(r.keyId,'fixture-key'); assert.equal(r.balance,600);
  assert.equal(f.read().keys,1); assert.equal(f.read().issues,1);
});
test('uncertain authoritative lookup does not blindly refund; resolved lookup settles', ()=>{
  const f=fixture();f.failLookup(true);
  assert.equal(f.run().code,'WELFARE_PENDING'); assert.equal(f.record().earn.balance,600);
  f.failLookup(false);
  assert.equal(f.run().ok,true); assert.equal(f.record().earn.balance,600);
  assert.equal(f.read().issues,1);
});
test('restarted checkout with durable debit and no committed grant refunds, without issuing', ()=>{
  const f=fixture();const r=f.record();
  r.earn.balance=600;
  r.welfarePending={id:'welfare-'+'1'.repeat(32),username,plan:'d1',cost:200};f.setRecord(r);
  assert.equal(f.run().code,'WELFARE_REFUNDED'); assert.equal(f.record().earn.balance,800);
  assert.equal(f.read().issues,0);
});
test('malformed or cross-account pending record cannot cause a refund or new debit', ()=>{
  const f=fixture();const r=f.record();
  r.welfarePending={id:'welfare-'+'1'.repeat(32),username:'other@example.invalid',plan:'d1',cost:200};f.setRecord(r);
  assert.equal(f.run().code,'WELFARE_PENDING'); assert.equal(f.record().earn.balance,800);
  assert.equal(f.read().commits,0); assert.equal(f.read().issues,0);
});
test('real license write failure rolls back in-memory issuance; attempts against isolated disk are idempotent', (t)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'welfare-fixture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cfg={dir,mirrorFile:path.join(dir,'mirror','status.json')};
  const lic=createLicenseCore({...cfg,allowEmptyState:true});lic.save();
  const id='welfare-'+'2'.repeat(32);
  const stateFile=path.join(dir,'state.json');
  const before=fs.readFileSync(stateFile,'utf8');
  const rename=fs.renameSync;
  const stub=t.mock.method(fs,'renameSync', (src,dest)=>{
    if(dest===stateFile) throw Object.assign(new Error('fixture permission error'),{code:'EACCES'});
    return rename(src,dest);
  });
  try {
    assert.throws(()=>lic.issueWelfareKey(username,'d1',now,id));
    assert.equal(lic.lookupWelfareKey(username,id),null);
    assert.equal(fs.readFileSync(stateFile,'utf8'),before);
  } finally {stub.mock.restore();}
  const key=lic.issueWelfareKey(username,'d1',now,id);
  const reopened=createLicenseCore(cfg);
  assert.equal(reopened.lookupWelfareKey(username,id).id,key.id);
  assert.equal(reopened.issueWelfareKey(username,'d1',now,id).id,key.id);
  assert.equal(reopened.accountKeys(username).length,1);
});

test('points days stack onto active membership instead of a parallel key', (t)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'welfare-stack-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const lic=createLicenseCore({dir,mirrorFile:path.join(dir,'mirror','status.json'),allowEmptyState:true});lic.save();
  // 已有在效按天会员（付费 d7 已激活）
  const paid=lic.issueKey(username,'d7','paid',now,{actor:'test'});
  lic.activateIssuedKey(username,paid.id,now,{});
  const before=lic.accountKeys(username).find((k)=>k.id===paid.id).expiresBaseMs;
  assert.equal(before, now+7*86400000);
  // 积分兑换 d7：叠加顺延 7 天，不发新钥、来源不改标
  const id='welfare-'+'3'.repeat(32);
  const r=lic.issueWelfareKey(username,'d7',now,id);
  assert.equal(r.stacked,true); assert.equal(r.stackedDays,7);
  assert.equal(r.newExpiresMs, now+14*86400000);
  assert.equal(lic.accountKeys(username).length,1);
  const key=lic.accountKeys(username)[0];
  assert.equal(key.source,'paid'); assert.equal(key.expiresBaseMs, now+14*86400000);
  // 幂等：同 welfareId 重发不重复叠加
  const again=lic.issueWelfareKey(username,'d7',now,id);
  assert.equal(again.stacked,true);
  assert.equal(lic.accountKeys(username)[0].expiresBaseMs, now+14*86400000);
  // 重开后回查仍认叠加记录
  const reopened=createLicenseCore({dir,mirrorFile:path.join(dir,'mirror','status.json')});
  assert.equal(reopened.lookupWelfareKey(username,id).stacked,true);
  // 再兑 d1 继续叠加
  const r2=reopened.issueWelfareKey(username,'d1',now,'welfare-'+'4'.repeat(32));
  assert.equal(r2.newExpiresMs, now+15*86400000);
});

test('points days stack as extraDays onto unactivated membership', (t)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'welfare-stack2-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const lic=createLicenseCore({dir,mirrorFile:path.join(dir,'mirror','status.json'),allowEmptyState:true});lic.save();
  const first=lic.issueWelfareKey(username,'d1',now,'welfare-'+'5'.repeat(32));
  assert.equal(first.stacked,undefined);
  const second=lic.issueWelfareKey(username,'d7',now,'welfare-'+'6'.repeat(32));
  assert.equal(second.stacked,true); assert.equal(second.newExpiresMs,null);
  assert.equal(lic.accountKeys(username).length,1);
  assert.equal(lic.accountKeys(username)[0].extraDays,7);
  lic.activateIssuedKey(username,first.id,now,{});
  assert.equal(lic.accountKeys(username)[0].expiresBaseMs, now+8*86400000);
});
