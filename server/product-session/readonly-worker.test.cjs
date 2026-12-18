'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspectWorker,encodeJob}=require('./readonly-worker.cjs');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
test('worker bytes must match the independently configured SHA and cannot be a symlink', t=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-worker-test-'));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  const file=path.join(d,'worker'),link=path.join(d,'substitute');
  fs.writeFileSync(file,'a local fixture executable',{mode:0o755});
  fs.symlinkSync(file,link);
  const pin=createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  assert.throws(()=>inspectWorker(link,pin));
  assert.throws(()=>inspectWorker(file,'0'.repeat(64)));
  fs.closeSync(inspectWorker(file,pin));
  fs.chmodSync(file,0o777);
  assert.throws(()=>inspectWorker(file,pin));
});
test('one private job contains only authorized identities, revisions, short budget and canonical token',()=>{
  const I={account_id:'account-A',login_id:'login-A',login_generation:1}, A={account_id:'account-A',login_id:'login-A',
    login_generation:1,device_id:'device-A',binding_revision:2,session_expires_at:Math.floor(Date.now()/1000)+30,capabilities:['ViewDesktop']},
    C={licenseRevision:3,revocationSequence:4};
  const t='01'.repeat(90);
  const b=encodeJob(I,A,C,t);
  assert.equal(b.subarray(0,4).toString(),'QFWJ');
  assert.equal(b.readUInt32BE(4),b.length-8);
  assert.deepEqual(b.subarray(8).toString().split('\n'),['account-A','device-A','login-A','1','2','3','4','20000',t]);
  assert.throws(()=>encodeJob({...I,account_id:'account-B'},A,C,t));
  assert.throws(()=>encodeJob(I,{...A,capabilities:['ViewDesktop','InputKeyboard']},C,t));
  assert.throws(()=>encodeJob(I,A,{...C,licenseRevision:0},t));
  assert.throws(()=>encodeJob(I,A,C,'a'.repeat(131)));
});
