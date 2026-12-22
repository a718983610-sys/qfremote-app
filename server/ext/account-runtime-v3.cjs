'use strict';
// Fresh 3.0 installation. Scope all state by a non-reusable subject. Sessions
// never identify a new account that happens to have the same display name.
const {DatabaseSync}=require('node:sqlite');
const {randomBytes,scrypt,timingSafeEqual,createHash}=require('node:crypto');
const {promisify}=require('node:util');
const {publicRegistrationIP,registrationExclusions}=require('../registration-ip.cjs');
const {recoveryIssuer}=require('../product-session/host-recovery.cjs');
const {createDeletionV3,DAY}=require('./account-deletion-v3.cjs');
const random=()=>randomBytes(32).toString('hex');
const hash=s=>createHash('sha256').update(s).digest('hex');
const derive=promisify(scrypt);
const check=ok=>{if(!ok)throw Error('ACCOUNT_UNAVAILABLE');};
const credentials=(password,salt)=>derive(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024});
const valid=s=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,63}$/.test(s)&&!Object.hasOwn(Object.prototype,s);

function openAccountRuntime({file,clock=Date.now,serverIPs=[],intervalMs=60000,
  purgeExternal,verifyEnrollment,registerEntitlement,recoveryKey,onError=()=>{}}){
  const excluded=registrationExclusions(serverIPs);
  const db=new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA secure_delete=ON;
    PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS accounts(
      subject TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,salt TEXT NOT NULL,verifier BLOB NOT NULL,
      registered INTEGER NOT NULL,mapping TEXT,disabled INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS cancellation(
      subject TEXT PRIMARY KEY REFERENCES accounts ON DELETE CASCADE, due INTEGER, record TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS pending_due ON cancellation(due);
    CREATE TABLE IF NOT EXISTS registration(
      subject TEXT PRIMARY KEY REFERENCES accounts ON DELETE CASCADE, ip TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS registration_window ON registration(ip,at);
    CREATE TABLE IF NOT EXISTS sessions(
      token_hash TEXT PRIMARY KEY,subject TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS devices(
      device TEXT PRIMARY KEY, subject TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
      fingerprint TEXT UNIQUE NOT NULL, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS restrictions(
      subject TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, reason TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS api_keys(
      id TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES devices ON DELETE CASCADE,
      digest TEXT UNIQUE NOT NULL, revision INTEGER NOT NULL);
  `);
  function atomic(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const v=fn();db.exec('COMMIT');return v;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }
  const byName=name=>db.prepare('SELECT * FROM accounts WHERE name=?').get(name);
  const isActive=subject=>!!db.prepare(`SELECT 1 FROM accounts WHERE subject=? AND disabled=0
    AND NOT EXISTS(SELECT 1 FROM restrictions WHERE subject=?)
    AND NOT EXISTS(SELECT 1 FROM cancellation WHERE subject=? AND due<=?)`).get(subject,subject,subject,clock());
  function session(token){
    const row=db.prepare('SELECT subject FROM sessions WHERE token_hash=? AND expires>?').get(hash(token),clock());
    check(row&&isActive(row.subject));
    return row.subject;
  }
  const userFor=token=>db.prepare('SELECT name FROM accounts WHERE subject=?').get(session(token)).name;
  const logout=token=>db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(token));
  async function changePassword(token,oldPassword,newPassword){
    const subject=session(token);
    check(typeof oldPassword==='string'&&oldPassword.length>=8&&oldPassword.length<=256);
    check(typeof newPassword==='string'&&newPassword.length>=8&&newPassword.length<=256&&newPassword!==oldPassword);
    const row=db.prepare('SELECT name,salt,verifier FROM accounts WHERE subject=?').get(subject);
    check(row);
    const oldVerifier=await credentials(oldPassword,row.salt);
    try {
      check(timingSafeEqual(row.verifier,oldVerifier));
    } finally { oldVerifier.fill(0); }
    const newSalt=random();
    const newVerifier=await credentials(newPassword,newSalt);
    try {
      return atomic(()=>{
        check(session(token)===subject);
        check(db.prepare('UPDATE accounts SET salt=?,verifier=? WHERE subject=? AND disabled=0')
          .run(newSalt,newVerifier,subject).changes===1);
        db.prepare('DELETE FROM sessions WHERE subject=?').run(subject);
        const freshToken=random();
        db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(freshToken),subject,clock()+3600000);
        return {user:row.name,token:freshToken};
      });
    } finally { newVerifier.fill(0); }
  }
  const read=account=>{
    const row=db.prepare('SELECT record FROM cancellation JOIN accounts USING(subject) WHERE name=?').get(account);
    return row?JSON.parse(row.record):null;
  };
  const deletion=createDeletionV3({
    now:clock,read,currentSubject:name=>byName(name)?.subject,
    verifyRequest:({token})=>({subject:session(token)}),
    write(account,prior,next){
      const due=next.status==='pending'?next.executeAfter:null;
      const result=prior?db.prepare('UPDATE cancellation SET due=?,record=? WHERE subject=? AND record=?')
        .run(due,JSON.stringify(next),next.subject,JSON.stringify(prior)):
        db.prepare('INSERT INTO cancellation VALUES(?,?,?)').run(next.subject,due,JSON.stringify(next));
      check(result.changes===1);
    }
  });
  async function requestDeletion(token,confirmText){
    const subject=session(token);
    const account=db.prepare('SELECT name FROM accounts WHERE subject=?').get(subject).name;
    return deletion.request({account,token,confirmText});
  }
  // Keep the deadline check, cascade and final deletion in one transaction.
  // A crash rolls back the entire local change. External cleanup must use
  // subject as its idempotency key and confirm every attached external store.
  function sweep(){
    const due=db.prepare('SELECT subject FROM cancellation WHERE due<=? ORDER BY due LIMIT 128').all(clock());
    let deleted=0,blocked=0;
    for(const {subject} of due){
      try{
        deleted+=atomic(()=>{
          const row=db.prepare(`SELECT * FROM accounts JOIN cancellation USING(subject)
             WHERE subject=? AND due<=?`).get(subject,clock());
          if(!row)return 0;
          const record=read(row.name);
          check(record?.subject===subject&&record.account===row.name&&record.status==='pending'
            &&record.requestedAt+15*DAY===record.executeAfter&&record.executeAfter===row.due);
          db.prepare('UPDATE accounts SET disabled=1 WHERE subject=?').run(subject);
          if(row.mapping||registerEntitlement||purgeExternal){
            check(purgeExternal?.({subject,account:row.name,mapping:row.mapping&&JSON.parse(row.mapping)})===true);
          }
          check(db.prepare('DELETE FROM accounts WHERE subject=? AND disabled=1').run(subject).changes===1);
          return 1;
        });
      }catch{blocked++;onError('PURGE_PENDING');}
    }
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(clock());
    return {deleted,blocked};
  }
  async function authenticate({action,account,password,ip}){
    check(valid(account)&&typeof password==='string'&&password.length>=8&&password.length<=256);
    const name=account.toLowerCase();
    const before=byName(name);
    const key=publicRegistrationIP(ip,excluded);
    const salt=before?.salt??random();
    const verifier=await credentials(password,salt);
    return atomic(()=>{
      const t=clock();
      if(action==='register'){
        check(!before&&!byName(name));
        if(key)check(db.prepare('SELECT count(*) AS n FROM registration WHERE ip=? AND at>?').get(key,t-600000).n<20);
        const subject=random();
        db.prepare('INSERT INTO accounts(subject,name,salt,verifier,registered) VALUES(?,?,?,?,?)').run(subject,name,salt,verifier,t);
        if(key)db.prepare('INSERT INTO registration VALUES(?,?,?)').run(subject,key,t);
      }else{
        check(action==='login'&&before&&byName(name)?.subject===before.subject&&timingSafeEqual(before.verifier,verifier));
        check(isActive(before.subject));
        const status=deletion.onVerifiedLogin(name,before.subject).status;
        check(['cancelled','no_match'].includes(status));
      }
      const row=byName(name);
      check(isActive(row.subject));
      const ledgerSubject='qfa_'+row.subject;
      if(action==='register'&&registerEntitlement)check(registerEntitlement(ledgerSubject,key,t)===true);
      const mapping=row.mapping&&JSON.parse(row.mapping);
      return {principal:row.subject,user:name,ledgerSubject,registrationDigest:hash(row.subject+'\n'+row.registered),
        mappingRevision:mapping?.mapping_revision??0,
        recordMapping:value=>db.prepare('UPDATE accounts SET mapping=? WHERE subject=? AND mapping IS NULL')
          .run(JSON.stringify(value),row.subject).changes===1};
    });
  }
  async function signIn(input){
    const {principal,user}=await authenticate(input);
    const token=random();
    check(isActive(principal));
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(token),principal,clock()+3600000);
    return {token,user};
  }
  // The verifier consumes a QFCore possession + local owner consent receipt.
  // Device IDs and fingerprints never come directly from request fields.
  function enroll(token,receipt){
    const subject=session(token);
    const proof=verifyEnrollment?.(receipt,subject);
    check(proof?.subject===subject&&valid(proof.device)&&/^[a-f0-9]{64}$/.test(proof.fingerprint)&&
      Number.isSafeInteger(proof.revision)&&proof.revision>0&&proof.expires>clock());
    atomic(()=>{
      const prior=db.prepare('SELECT * FROM devices WHERE device=?').get(proof.device);
      if(prior){
        check(prior.subject===subject&&proof.revision>=prior.revision);
        if(proof.revision===prior.revision){check(prior.fingerprint===proof.fingerprint);return;}
        db.prepare('DELETE FROM devices WHERE device=?').run(proof.device);
      }
      db.prepare('INSERT INTO devices VALUES(?,?,?,?)').run(proof.device,subject,proof.fingerprint,proof.revision);
    });
  }
  const list=token=>db.prepare('SELECT device FROM devices WHERE subject=? ORDER BY device').all(session(token)).map(d=>d.device);
  const owned=(token,device)=>{
    const row=db.prepare('SELECT name,revision FROM accounts JOIN devices USING(subject) WHERE device=? AND subject=?')
      .get(device,session(token));
    check(row);return row;
  };
  // Browser sessions alone never authorize a recovery. A fresh password
  // check is not a login and must not cancel a pending account deletion.
  async function authorizeRecovery(token,request,loginPassword){
    const subject=session(token);
    check(recoveryKey&&typeof loginPassword==='string'&&loginPassword.length>=8&&loginPassword.length<=256);
    const row=db.prepare('SELECT salt,verifier FROM accounts WHERE subject=?').get(subject);
    const issue=recoveryIssuer({
      key:recoveryKey,clock,
      async verifyFreshPassword(password){
        const value=await credentials(password,row.salt);
        try {
          const current=db.prepare('SELECT verifier FROM accounts WHERE subject=?').get(session(token));
          return {subject,method:'password',verified:session(token)===subject&&
            timingSafeEqual(row.verifier,value)&&timingSafeEqual(current.verifier,value)};
        }finally{value.fill(0);}
      },
      hostOwner(device){
        check(session(token)===subject);
        return db.prepare('SELECT subject AS owner,revision,fingerprint FROM devices WHERE device=? AND subject=?')
          .get(device,subject);
      }
    });
    return issue(request,loginPassword);
  }
  function generate(token,device){
    const {revision}=owned(token,device);
    const secret='qfr_'+random(), id=random();
    db.prepare('INSERT INTO api_keys VALUES(?,?,?,?)').run(id,device,hash(secret),revision);
    return {id,secret,device};
  }
  function revoke(token,device,id){
    owned(token,device);
    return db.prepare('DELETE FROM api_keys WHERE id=? AND device=?').run(id,device).changes===1;
  }
  function authorize(secret,device){
    const row=db.prepare(`SELECT subject FROM api_keys JOIN devices USING(device)
       WHERE device=? AND digest=? AND api_keys.revision=devices.revision`).get(device,hash(secret));
    return !!row&&isActive(row.subject);
  }
  function inventory(token,device){
    owned(token,device);
    return db.prepare('SELECT id FROM api_keys WHERE device=?').all(device).map(k=>k.id);
  }
  const timer=setInterval(()=>{try{sweep();}catch{onError('SWEEP_FAILED');}},intervalMs);
  timer.unref();
  sweep();
  return Object.freeze({authenticate,signIn,isActive,session,userFor,logout,changePassword,requestDeletion,sweep,
    enroll,list,owned,authorizeRecovery,inventory,generate,revoke,authorize,close(){clearInterval(timer);db.close();}});
}
module.exports={openAccountRuntime};
