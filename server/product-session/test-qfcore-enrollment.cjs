'use strict';
// Isolated verification ONLY. Known public laboratory host. No production
// signing, session endpoint, migration or key distribution.
const assert=require('node:assert/strict');
const {sign,createHash}=require('node:crypto');
const {once}=require('node:events');
const {canon}=require('./local-authority-wire.cjs');
const digest=data=>createHash('sha256').update(data).digest('hex');
const now=()=>Math.floor(Date.now()/1000);
const base={deployment:'local-native-verify-proof',channel:'web'};
const device='device-a';
const bridgeCrypto=require('node:crypto');
const decodeHex=s=>Buffer.from(s,'hex');
const encodedKey=k=>Buffer.from(k.export({format:'jwk'}).x,'base64url');
const pairMsg=(domain,role,e)=>Buffer.from(domain+'\n'+base.deployment+'\n'+role+'\n'+canon(e));
const LP4=x=>{const b=Buffer.from(x), n=Buffer.alloc(4);n.writeUInt32BE(b.length);return Buffer.concat([n,b]);};
function unframe(data,domain,count){
  const fields=[];
  for(let i=0;i<data.length;){
    assert.ok(i+8<=data.length);
    const n=Number(data.readBigUInt64BE(i));i+=8;assert.ok(i+n<=data.length);
    fields.push(data.subarray(i,i+n));i+=n;
  }
  assert.equal(fields.length,count+1);assert.equal(fields.shift().toString(),domain);
  return fields;
}
// Independent Node verifier of the exact canonical detached COSE emitted by
// sign_device_proof. No general CBOR parser, every prefix and length is fixed.
function verifyRecord(f,w,pre,event) {
  assert.equal(event.consent_sha256,digest(w.consent_record));
  assert.equal(event.possession_sha256,digest(w.proof_record));
  const [consentPin,consentMsg,consentSig]=unframe(w.consent_record,'qfr.consent-evidence/1',3);
  const [context,canonical,cose]=unframe(w.proof_record,'qfr.possession-evidence/1',3);
  const [salt,conn,point,authPin,authMsg,authSig,consent]=unframe(context,'qfr.device-enrollment/1',7);
  assert.equal(salt.length,32);assert.equal(conn.length,8);assert.ok(conn.readBigUInt64BE()>0n);
  assert.deepEqual(consent,w.consent_record);
  for(const [role,pin,msg,sig] of [['consent',consentPin,consentMsg,consentSig],['authenticator',authPin,authMsg,authSig]]){
    assert.deepEqual(pin,encodedKey(f.keys[role].publicKey));
    assert.deepEqual(msg,pairMsg('qfr.enrollment-preflight/1',role,pre));
    assert.equal(bridgeCrypto.verify(null,msg,f.keys[role].publicKey,sig),true);
  }
  assert.equal(point.length,65);assert.equal(point[0],4);assert.equal(digest(point),event.key_fingerprint);
  const kid=decodeHex(event.key_fingerprint);
  const nonce=decodeHex(digest(context)).subarray(0,16);
  const payload=Buffer.concat([LP4('qfcore.device-proof.v1'),LP4('registration'),nonce,LP4(event.device_id),Buffer.alloc(8),kid]);
  assert.deepEqual(canonical,payload);
  const header=Buffer.concat([decodeHex('5826a20126045820'),kid]);
  const prefix=Buffer.concat([decodeHex('d284'),header,decodeHex('a0f65840')]);
  assert.equal(cose.length,prefix.length+64);assert.deepEqual(cose.subarray(0,-64),prefix);
  assert.ok(payload.length>23&&payload.length<=255);
  const tbs=Buffer.concat([decodeHex('846a'),Buffer.from('Signature1'),header,Buffer.from([0x40,0x58,payload.length]),canonical]);
  const key=bridgeCrypto.createPublicKey({format:'jwk',key:{kty:'EC',crv:'P-256',
    x:point.subarray(1,33).toString('base64url'),y:point.subarray(33).toString('base64url')}});
  assert.ok(bridgeCrypto.verify('sha256',tbs,{key,dsaEncoding:'ieee-p1363'},cose.subarray(-64)));
}

async function exchange(f,s) {
  assert.ok(process.env.NODE_TEST_CONTEXT,'only a local node:test fixture');
  const exe=process.env.QFR_FIXTURE_EXE;
  const supplied=process.env.QFR_FIXTURE_SHA256;
  assert.ok(exe&&supplied&&/^[0-9a-f]{64}$/.test(supplied));
  assert.equal(digest(require('node:fs').readFileSync(exe)),supplied);
  const child=require('node:child_process').spawn(exe,
    ['--exact','qfr_private_bridge_fixture','--nocapture','--quiet'],
    {stdio:['pipe','pipe','pipe'],timeout:15000});
  const exited=once(child,'exit');
  const lines=require('node:readline').createInterface({input:child.stdout,crlfDelay:Infinity});
  let err='';child.stderr.on('data',v=>{err+=String(v).slice(0,1024);});
  function send(v){child.stdin.write((Buffer.isBuffer(v)?v.toString('base64url'):v)+'\n');}
  const w={};let pre,event;
  try {
    send(s.a.account_id);send(s.session.login_id);
    for(const role of ['authenticator','consent','enrollment'])send(encodedKey(f.keys[role].publicKey));
    for await(const line of lines){
      const m=/@@([a-z_]+) ([a-zA-Z0-9_-]+)$/.exec(line);if(!m)continue;
      assert.ok(!Object.hasOwn(w,m[1]));w[m[1]]=Buffer.from(m[2],'base64url');
      if(m[1]==='consent_pre'){
        assert.equal(w.device.toString('hex'),s.publicKid);
        const candidate=JSON.parse(w.auth_pre.toString().split('\n')[3]);
        assert.match(candidate.op_id,/^[a-f0-9]{64}$/);
        assert.ok(now()-candidate.at_unix>=0&&now()-candidate.at_unix<30);
        pre={schema:'qfr.authority-event.v1',...base,op_id:candidate.op_id,at_unix:candidate.at_unix,action:'bind',
          account_id:s.a.account_id,mapping_revision:s.a.mapping_revision,login_id:s.session.login_id,
          device_id:device,device_class:'pc',key_fingerprint:w.device.toString('hex'),expected_binding_revision:0,
          purpose:'qfcore_owner_view'};
        for(const [role,msg] of [['authenticator',w.auth_pre],['consent',w.consent_pre]]){
          assert.deepEqual(msg,pairMsg('qfr.enrollment-preflight/1',role,pre));
          send(sign(null,msg,f.keys[role].privateKey));
        }
      }
      if(m[1]==='consent'){
        event=JSON.parse(w.event);
        assert.deepEqual(event,{...pre,consent_sha256:digest(w.consent_record),possession_sha256:digest(w.proof_record)});
        assert.equal(canon(event),w.event.toString());
        verifyRecord(f,w,pre,event);
        // Tampering even with a recomputed outer evidence hash is rejected.
        const bad=Buffer.from(w.proof_record);bad[bad.length-1]^=1;
        assert.throws(()=>verifyRecord(f,{...w,proof_record:bad},pre,{...event,possession_sha256:digest(bad)}));
        for(const role of ['enrollment','consent']){
          assert.deepEqual(w[role],pairMsg('qfr.authority-source/1',role,event));
          send(sign(null,w[role],f.keys[role].privateKey));
        }
      }
    }
    assert.equal((await exited)[0],0,err);
    assert.ok(w.envelope);
    const frame=JSON.parse(w.envelope);
    assert.deepEqual(frame.event,event);
    assert.deepEqual(w.envelope,Buffer.from(canon(frame)));
    for(const role of ['consent','enrollment']){
      const sig=Buffer.from(frame.signatures[role],'base64url');
      assert.ok(bridgeCrypto.verify(null,w[role],f.keys[role].publicKey,sig));
    }
    return {envelope:w.envelope,event};
  } finally {
    child.stdin.end();if(child.exitCode===null)child.kill();
  }
}

module.exports={exchange};
