'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {fixture} = require('./ai-session-fixture.cjs');
const {createLeaCore} = require('../lea-core');

const windowMs = 600000;
test('old snapshots and minute journals agree across restarts, late cleanup and the exact retention boundary', t => {
  const {coreOptions,dir,state} = fixture(t);
  const restart=()=>createLeaCore(coreOptions);
  const origin=state.now=Math.floor(state.now/60000)*60000+123;
  const snapshot=path.join(dir,'nonce-seen.json');
  const legacy=JSON.stringify({accountA:{'old-request':origin}});
  fs.writeFileSync(snapshot,legacy);
  const initial=restart();
  assert.equal(initial.nonceCheck('accountA','old-request'),false);
  assert.equal(initial.nonceCheck('accountA','new-request'),true);
  assert.equal(initial.nonceCheck('accountB','new-request'),true);
  assert.equal(initial.nonceCheck('accountB','__proto__'),true);
  assert.equal(fs.readFileSync(snapshot,'utf8'),legacy,'incremental requests do not rewrite the snapshot');
  const folder=snapshot+'.d';
  const first=fs.readdirSync(folder);
  assert.equal(first.length,1);
  const segment=path.join(folder,first[0]);
  assert.equal(fs.readFileSync(segment,'utf8').trim().split('\n').length,3);
  if(process.platform!=='win32') assert.equal(fs.statSync(segment).mode&0o077,0);
  const resumed=restart();
  for(const [bucket,id] of [['accountA','old-request'],['accountA','new-request'],['accountB','new-request'],['accountB','__proto__']]) {
    assert.equal(resumed.nonceCheck(bucket,id),false);
  }
  state.now=origin+windowMs;
  assert.equal(resumed.nonceCheck('accountA','new-request'),false);
  assert.equal(resumed.nonceCheck('accountA','old-request'),false);
  state.now++;
  assert.equal(resumed.nonceCheck('accountA','new-request'),true);
  assert.equal(resumed.nonceCheck('accountA','old-request'),true);
  state.now+=60000;
  fs.writeFileSync(path.join(folder,'unrelated.log'),'keep');
  assert.equal(resumed.nonceCheck('accountA','new-request'),false);
  assert.equal(fs.existsSync(segment),false);
  assert.equal(fs.readFileSync(path.join(folder,'unrelated.log'),'utf8'),'keep');
  assert.equal(restart().nonceCheck('accountA','old-request'),false);
});

test('broken or unwritable request history blocks a dispatch without charging, and recovers after repair',async t=>{
  const {coreOptions,dir,issue,exec,state,core}=fixture(t);
  const k=await issue();
  const headers={authorization:'Bearer '+k.key,'x-qfr-nonce':'persistent-header',
    'x-qfr-timestamp':String(Math.floor(state.now/1000))};
  const folder=path.join(dir,'nonce-seen.json.d');
  fs.writeFileSync(folder,'not a directory');
  const failure=await exec(k.key);
  assert.equal(failure.status,503);
  assert.equal(failure.json.code,'QFR_REPLAY_STORE_UNAVAILABLE');
  assert.equal(state.sent.length,0);
  assert.equal(core.listKeys('alice')[0].quota_used,0);
  fs.unlinkSync(folder);
  assert.equal(core.authenticate(headers).ok,true);
  const file=path.join(folder,fs.readdirSync(folder)[0]);
  const intact=fs.readFileSync(file);
  fs.appendFileSync(file,'["partial"');
  const recovered=createLeaCore(coreOptions);
  assert.equal(recovered.authenticate(headers).code,'QFR_REPLAY_STORE_UNAVAILABLE');
  fs.writeFileSync(file,intact);
  assert.equal(recovered.authenticate(headers).code,'QFR_REPLAY_DETECTED');
  assert.equal(recovered.authenticate({...headers,'x-qfr-nonce':'fresh-header'}).ok,true);
  const old=path.join(dir,'nonce-seen.json');
  fs.writeFileSync(old,'{');
  assert.equal(createLeaCore(coreOptions).authenticate(headers).code,'QFR_REPLAY_STORE_UNAVAILABLE');
  assert.equal(fs.readFileSync(old,'utf8'),'{');
});

test('the active window stays bounded on disk and in memory during uninterrupted input',t=>{
  const {core,dir,state,coreOptions}=fixture(t);
  for(let minute=0;minute<35;minute++){
    for(let i=0;i<50;i++) assert.equal(core.nonceCheck('one',minute+'-request-'+i),true);
    state.now+=60000;
  }
  assert.equal(fs.readdirSync(path.join(dir,'nonce-seen.json.d')).length,11);
  assert.equal(core._test.nonceSeen.get('one').size,550);
  const restart=createLeaCore(coreOptions);
  assert.equal(restart.nonceCheck('one','25-request-2'),false);
  assert.equal(restart.nonceCheck('one','24-request-2'),true);
});

test('offline downgrade preserves current requests in the old snapshot without logging credentials',t=>{
  const {core,dir}=fixture(t);
  assert.equal(core.nonceCheck('account-wide','never-print-this'),true);
  const checkpoint=()=>require('node:child_process').spawnSync(process.execPath,[
    path.resolve(__dirname,'../nonce-ledger.js'),'--checkpoint-offline',dir],{encoding:'utf8'});
  const result=checkpoint();
  assert.equal(result.status,0);
  assert.ok(!(result.stdout+result.stderr).includes('never-print-this'));
  const file=path.join(dir,'nonce-seen.json');
  const snapshot=fs.readFileSync(file,'utf8');
  assert.equal(typeof JSON.parse(snapshot)['account-wide']['never-print-this'],'number');
  const folder=file+'.d';
  fs.appendFileSync(path.join(folder,fs.readdirSync(folder)[0]),'[invalid');
  assert.equal(checkpoint().status,1);
  assert.equal(fs.readFileSync(file,'utf8'),snapshot);
});
