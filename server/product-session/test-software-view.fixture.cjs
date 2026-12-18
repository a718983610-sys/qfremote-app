'use strict';

// A fixture-only, independent Software signer and policy mirror. It does
// not run host capture or expose the account proof to an HTTP client.
const fs=require('node:fs'),path=require('node:path');
const {sha}=require('./local-authority-wire.cjs');
const {randomBytes,generateKeyPairSync,sign}=require('node:crypto');
const assert=require('node:assert/strict');
const {createSoftwareReadonlyProcessTransport}=require('./readonly-worker.cjs');
const LEAF='b'.repeat(64);
const DEVICE='device-a';
const DEVICE_KID='a4011310f7c1715bc18ed1fa99cc454e0913d0acf373bd4309bf4b967d4f30c1';
const KID='qfr-software-lab-ticket';
const HEADER='qfr-native-software-lab-v1';
const POLICY='qfr-native-software-lab-policy/1\n';
const NATIVE='QFCORE-SOFTWARE-VIEW-TOKEN-v1',LEGACY='QFCORE-ACCOUNT-TOKEN-v1';
const time=()=>Math.floor(Date.now()/1000);
function privateWrite(file,bytes){fs.writeFileSync(file,bytes,{mode:0o600,flag:'wx'});}
const scopeSources=['segments','reuse-segment-id','play','withdraw-first','withdraw-second','wrong-key','wrong-scope','web-token','reject-transport'];

function softwareFixture(t,root,mode,withdraw) {
  assert.ok(process.env.NODE_TEST_CONTEXT&&scopeSources.includes(mode));
  const dir=fs.mkdtempSync(path.join(root,'software-frame-lab-'));
  const cleanFile=path.join(dir,'cleanup-fixture.txt'),progress=path.join(dir,'frame-number');
  const file=path.resolve(process.env.QFR_SOFTWARE_MEDIA_TEST_WORKER);
  const signer=generateKeyPairSync('ed25519'),policy=generateKeyPairSync('ed25519'),wrong=generateKeyPairSync('ed25519');
  const pub=k=>k.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('hex');
  const multi=['segments','reuse-segment-id'].includes(mode),seen=new Set();
  const state={issued:0,withdrawnAt:0,configuredScope:null,retired:0,unique:0};
  function subjectSigned(domain,key,subject,start,end,token) {
    const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
    const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(n));return b;};
    const text=s=>{const b=Buffer.from(s,'ascii');return Buffer.concat([u32(b.length),b]);};
    const bytes=Buffer.concat([Buffer.from(domain),text(KID),text(token),text(subject.account_id),
      text(subject.login_id),u64(start),u64(end),u32(1),text(DEVICE),u32(1),Buffer.from([0,1])]);
    return Buffer.concat([bytes,sign(null,bytes,key.privateKey)]).toString('hex');
  }
  const softwareView=createSoftwareReadonlyProcessTransport({
    workerPath:file,workerSha256:sha(fs.readFileSync(file)),serverAddress:'127.0.0.1:9',caPolicyPath:dir,leafPin:LEAF,
    authorizeSoftwareView(subject,access,context) {
      assert.equal(subject.channel,'software');assert.equal(context.channel,'software');
      assert.equal(subject.account_id,access.account_id);assert.equal(subject.login_id,access.login_id);
      assert.equal(subject.login_generation,access.login_generation);assert.equal(access.device_id,DEVICE);
      assert.deepEqual(access.capabilities,['ViewDesktop']);
      assert.ok(context.mappingRevision>0&&context.directoryRevision>0&&context.licenseRevision>0&&context.revocationSequence>0);
      state.issued++;
      if(!multi)assert.equal(state.issued,1);
      if(state.issued>1){
        // A previous process must already have proved an idle relay, no
        // injected input, clean bound close and at least one scope check.
        const old=fs.readFileSync(cleanFile,'utf8').trim();
        assert.match(old,/^idle-zero input-zero ended=true checks=[1-9]\d* matched=[1-9]\d*$/);
        assert.ok(decodeCount()>0);
        for(const file of [cleanFile,progress,path.join(dir,'current-scope.txt')])
          fs.renameSync(file,file+'.retired-'+state.issued);
        state.retired++;
      }
      state.configuredScope={account:subject.account_id,login:subject.login_id,device:access.device_id};
      const issued=time(),end=Math.min(issued+10,access.session_expires_at),token=mode==='reuse-segment-id'&&seen.size?
        [...seen][0]:'ro_'+randomBytes(16).toString('hex');
      seen.add(token);state.unique=seen.size;
      assert.ok(end>issued+1);
      if(state.issued===1)privateWrite(path.join(dir,'public-fixture.txt'),[HEADER,KID,pub(signer),pub(policy),DEVICE_KID,subject.account_id,''].join('\n'));
      const text=Buffer.from(POLICY+[KID,token,subject.account_id,subject.login_id,DEVICE,'software',issued,end,
        access.login_generation,access.binding_revision+(mode==='wrong-scope'?1:0),
        context.licenseRevision,context.revocationSequence,DEVICE_KID,''].join('\n'));
      const sig=sign(null,text,policy.privateKey).toString('hex');
      privateWrite(path.join(dir,'current-scope.txt'),Buffer.concat([text,Buffer.from(sig+'\n')]));
      return subjectSigned(mode==='web-token'?LEGACY:NATIVE,mode==='wrong-key'?wrong:signer,subject,issued,end,token);
    }
  });
  t.after(()=>softwareView.dispose());
  function decodeCount() {
    try {return Number(fs.readFileSync(progress,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return 0;}
  }
  function nativeLoginSample(){
    const target=mode==='withdraw-first'?1:mode==='withdraw-second'?2:0;
    if(target&&state.withdrawnAt===0&&decodeCount()>=target){
      state.withdrawnAt=target;
      const d=state.configuredScope;
      assert.ok(d);
      // Deliberately leave the fixture's independent native mirror stale.
      // The actual HTTP write must be stopped solely by the live SQLite check,
      // even though the Software worker completed a frame a moment ago.
      assert.ok(fs.existsSync(path.join(dir,'current-scope.txt')));
      assert.equal(withdraw(d).state,'policy_applied_deny');
    }
  }
  async function cleanup() {
    const limit=Date.now()+4500;
    for(;;){
      if(fs.existsSync(cleanFile)){
        const text=fs.readFileSync(cleanFile,'utf8').trim();
        if(text) {
          const m=/^idle-zero input-zero ended=(true|false) checks=(\d+) matched=(\d+)$/.exec(text);
          assert.ok(m,text);
          return {ended:m[1]==='true',checks:Number(m[2]),matched:Number(m[3])};
        }
      }
      assert.ok(Date.now()<limit,'Software worker cleanup evidence missing');
      await new Promise(r=>setTimeout(r,25));
    }
  }
  return {softwareView,nativeLoginSample,state,decodeCount,cleanup};
}
module.exports={softwareFixture,DEVICE,DEVICE_KID};
