'use strict';

// Offline, operator-assembled service. No listener, API routes, remote client,
// automatic migration, directory enumeration by name, or session mint endpoint.
const {randomBytes}=require('node:crypto');
const {sha,requireTrue,checkHash,checkId,count,positive,fields,canon,sync,now,makeWire}=require('./local-authority-wire.cjs');
const {openStore}=require('./local-authority-store.cjs');
const {readLicenseSnapshot}=require('./license-snapshot.cjs');

const makeId=prefix=>prefix+randomBytes(16).toString('hex');
const bounded=(run,def=null)=>{try{return run();}catch{return def;}};
const refusal=Object.freeze({ok:false,code:'AUTHORITY_REJECTED'});
const get=(db,sql,...args)=>db.prepare(sql).get(...args);
const run=(db,sql,...args)=>db.prepare(sql).run(...args);
const one=(db,sql,...args)=>requireTrue(run(db,sql,...args).changes===1);
const account=(db,a)=>{
  const v=get(db,'SELECT * FROM accounts WHERE account_id=? AND retired=0',a);
  requireTrue(v);return v;
};
function unpublish(db,accountId) {
  for(const table of ['projections','floor.partitions'])
    run(db,'DELETE FROM '+table+' WHERE session_hash IN (SELECT session_hash FROM logins WHERE account_id=?)',accountId);
}
function changed(db,accountId) {
  one(db,'UPDATE accounts SET acl_revision=acl_revision+1 WHERE account_id=?',accountId);
  unpublish(db,accountId);
}
function revoked(db,a,e,reason,device=null,loginId=null) {
  const seq=a.revocation_sequence+1;
  positive(seq);
  one(db,'UPDATE accounts SET revocation_sequence=? WHERE account_id=?',seq,a.account_id);
  one(db,'INSERT INTO revocations VALUES(?,?,?,?,?,?,?,?,?)',
    a.account_id,seq,e.op_id,e.action,device?.device_id??null,device?.binding_revision??null,loginId,reason,now());
  changed(db,a.account_id);
  return {revocation_sequence:seq,state:'policy_applied_deny'};
}
function invalidateIdentity(db,a,e,reason) {
  run(db,'UPDATE logins SET active=0 WHERE account_id=? AND active=1',a.account_id);
  run(db,'UPDATE devices SET active=0,binding_revision=binding_revision+1 WHERE account_id=? AND active=1',a.account_id);
  return revoked(db,a,e,reason);
}
function map(db,e) {
  const prior=get(db,'SELECT * FROM accounts WHERE principal=?',e.principal_sha256);
  const id=prior?.account_id??makeId('qfa_');
  const revision=e.expected_mapping_revision+1;
  positive(revision);
  if(prior){
    requireTrue(!prior.retired && prior.mapping_revision===e.expected_mapping_revision);
    invalidateIdentity(db,prior,e,'mapping_replaced');
    one(db,'UPDATE accounts SET ledger_subject=?,mapping_revision=? WHERE account_id=?',e.ledger_subject,revision,id);
  } else {
    requireTrue(e.expected_mapping_revision===0);
    one(db,'INSERT INTO accounts VALUES(?,?,?,1,1,1,0,0,0)',id,e.principal_sha256,e.ledger_subject);
  }
  // Retired ledger subjects and review evidence never become available again.
  one(db,'INSERT INTO subjects VALUES(?,?,?)',e.ledger_subject,id,e.review_sha256);
  return {account_id:id,mapping_revision:revision};
}
function checkExistingSession(readSessionByHash,h,labelHash,expiry,principal) {
  const s=sync(readSessionByHash(h));
  requireTrue(s && typeof s.user==='string' && s.user.length>0 && s.user.length<=128 && sha(s.user)===labelHash);
  requireTrue(s.exp===expiry && expiry>Date.now() && Math.floor(expiry/1000)>now());
  if (s.principal !== undefined) requireTrue(s.principal===principal);
}
function recordLogin(db,a,e,readSessionByHash) {
  requireTrue(a.principal===e.principal_sha256 && a.mapping_revision===e.mapping_revision);
  checkExistingSession(readSessionByHash,e.session_hash,e.subject_sha256,e.http_expires_at_ms,a.principal);
  const id=makeId('qfl_'),generation=a.login_counter+1;
  positive(generation);
  one(db,'INSERT INTO logins VALUES(?,?,?,?,?,?,?,?,1)',id,e.session_hash,e.subject_sha256,
    a.account_id,e.mapping_revision,generation,e.http_expires_at_ms,e.channel);
  one(db,'UPDATE accounts SET login_counter=? WHERE account_id=?',generation,a.account_id);
  return {login_id:id,login_generation:generation};
}
function liveLogin(db,h,readSessionByHash,channel) {
  const l=get(db,'SELECT * FROM logins WHERE session_hash=? AND active=1',h);
  requireTrue(l && l.channel===channel);
  const a=account(db,l.account_id);
  requireTrue(l.mapping_revision===a.mapping_revision);
  checkExistingSession(readSessionByHash,h,l.subject_hash,l.http_expires_at_ms,a.principal);
  return {a,l};
}
function readMeta(a,license,pins,sampleMs) {
  const meta=fields(sync(license.readMetadata(a.account_id,sampleMs)),['kind','sourceId','revision','observedAtMs','validUntilMs']);
  const when=now()*1000;
  positive(meta.revision);positive(meta.observedAtMs);positive(meta.validUntilMs);
  requireTrue(meta.kind==='isolated' && meta.sourceId===pins.license && meta.revision>=a.license_floor &&
    meta.observedAtMs<=when && when<meta.validUntilMs && meta.validUntilMs-meta.observedAtMs<=30000);
  return {...meta};
}
function entitled(db,a,license,wire) {
  const nowMs=now()*1000;
  const m=readMeta(a,license,wire.pins,nowMs);
  const result=readLicenseSnapshot({ledger:license.ledger,readMetadata:()=>readMeta(a,license,wire.pins,nowMs),
    resolveVerifiedSubject:id=>id===a.account_id ? {accountId:id,ledgerSubject:a.ledger_subject,revision:m.revision}:null},
    {kind:'isolated',sourceId:wire.pins.license,revision:m.revision,accountId:a.account_id,channel:wire.channel,nowMs});
  requireTrue(result.ok);
  if(m.revision>a.license_floor) {
    one(db,'UPDATE accounts SET license_floor=? WHERE account_id=?',m.revision,a.account_id);
    unpublish(db,a.account_id);
  }
  return result.snapshot;
}

function applyBinding(db,a,e,readSessionByHash,license,wire) {
  const ref=get(db,'SELECT session_hash FROM logins WHERE login_id=? AND account_id=? AND active=1 AND channel=?',e.login_id,a.account_id,e.channel);
  requireTrue(ref && a.mapping_revision===e.mapping_revision);
  liveLogin(db,ref.session_hash,readSessionByHash,wire.channel);
  const prior=get(db,'SELECT * FROM devices WHERE device_id=?',e.device_id);
  if(prior){
    requireTrue(!get(db,"SELECT 1 FROM revocations WHERE account_id=? AND device_id=? AND reason IN('admin_deny','hardware_retired') LIMIT 1",
      a.account_id,e.device_id));
    requireTrue(prior.account_id===a.account_id && !prior.active && prior.key_fingerprint===e.key_fingerprint &&
      prior.device_class===e.device_class && prior.binding_revision===e.expected_binding_revision);
  } else requireTrue(e.expected_binding_revision===0);
  const entitlement=entitled(db,a,license,wire);
  const n=get(db,'SELECT COUNT(*) AS n FROM devices WHERE account_id=? AND device_class=? AND active=1',
    a.account_id,e.device_class).n;
  const max=entitlement.quota[e.device_class+'_max'];
  requireTrue(max===null || n<max);
  const revision=e.expected_binding_revision+1,order=a.acl_revision+1;
  positive(revision);positive(order);
  if(prior) one(db,'UPDATE devices SET active=1,binding_revision=?,activation_order=? WHERE device_id=?',revision,order,e.device_id);
  else one(db,'INSERT INTO devices VALUES(?,?,?,?,?,1,?)',e.device_id,e.key_fingerprint,a.account_id,e.device_class,revision,order);
  for(const proof of [e.possession_sha256,e.consent_sha256]) one(db,'INSERT INTO evidence VALUES(?,?,?)',proof,e.device_id,e.op_id);
  changed(db,a.account_id);
  return {binding_revision:revision,acl_revision:order};
}
function mutate(db,e,readSessionByHash,license,wire) {
  if(e.action==='map') return map(db,e);
  if(e.action==='verified_login') {
    // Map only an active, previously reviewed immutable principal. Keep lookup,
    // revision check, live-session check and login generation in this transaction.
    const a=get(db,'SELECT * FROM accounts WHERE principal=? AND retired=0',e.principal_sha256);
    requireTrue(a);
    return {account_id:a.account_id,...recordLogin(db,a,e,readSessionByHash)};
  }
  const a=account(db,e.account_id);
  switch(e.action){
    case 'login': return recordLogin(db,a,e,readSessionByHash);
    case 'bind': return applyBinding(db,a,e,readSessionByHash,license,wire);
    case 'logout':
      one(db,'UPDATE logins SET active=0 WHERE login_id=? AND account_id=? AND active=1 AND channel=?',
        e.login_id,a.account_id,e.channel);
      return revoked(db,a,e,e.reason,null,e.login_id);
    case 'revoke': {
      const next=e.expected_binding_revision+1;
      positive(next);
      one(db,'UPDATE devices SET active=0,binding_revision=? WHERE account_id=? AND device_id=? AND active=1 AND binding_revision=?',
        next,a.account_id,e.device_id,e.expected_binding_revision);
      const d={device_id:e.device_id,binding_revision:next};
      return {...d,...revoked(db,a,e,e.reason,d)};
    }
    case 'retire': {
      requireTrue(a.mapping_revision===e.expected_mapping_revision);
      const r=invalidateIdentity(db,a,e,e.reason);
      one(db,'UPDATE accounts SET retired=1 WHERE account_id=?',a.account_id);
      return r;
    }
    default: requireTrue(false);
  }
}

// A downgrade suspends excess devices in original enrollment order. It
// never transfers ownership or deletes a binding. No name-based lookup.
function allowedPredicate(tier) {
  requireTrue(tier==='standard'||tier==='pro');
  const p='d.active=1';
  return tier==='pro'?p:p+' AND (SELECT COUNT(*) FROM devices x WHERE x.account_id=d.account_id '+
    'AND x.active=1 AND x.device_class=d.device_class AND x.activation_order<d.activation_order)<2';
}
function page(db,a,p,after) {
  const rows=db.prepare('SELECT d.device_id FROM devices d WHERE d.account_id=? AND d.device_id>? AND '+
    allowedPredicate(p.tier)+' ORDER BY d.device_id LIMIT 33').all(a.account_id,after??'');
  return {page_after:after,ids:rows.slice(0,32).map(d=>d.device_id),has_more:rows.length===33};
}
function deviceRecord(db,a,p,id) {
  const d=get(db,'SELECT d.*,('+allowedPredicate(p.tier)+') AS allowed FROM devices d WHERE d.account_id=? AND d.device_id=?',
    a.account_id,id);
  requireTrue(d);
  return {device_id:d.device_id,binding_revision:d.binding_revision,grant:d.allowed?'owner':'denied',
    revoke_state:d.active?'clear':'applied_revocation'};
}
function projection(wire,db,a,l,p) {
  const identity={account_id:a.account_id,login_id:l.login_id,login_generation:l.login_generation,mapping_revision:a.mapping_revision};
  const times={observed_at_unix:p.observed_at_unix,valid_until_unix:p.valid_until_unix};
  const bound={...identity,...times,acl_revision:p.acl_revision,license_revision:p.license_revision,
    revocation_sequence:p.revocation_sequence,commit_serial:p.commit_serial};
  const login=wire.body('login',l.session_hash,{...identity,...times,ledger_subject:a.ledger_subject,status:'active',
    http_expires_at_ms:l.http_expires_at_ms,login_expires_at_unix:Math.floor(l.http_expires_at_ms/1000)});
  const login_sha256=sha(login);
  function access(scope,selector) {
    const data=scope==='page'?page(db,a,p,selector):deviceRecord(db,a,p,selector);
    return {bytes:wire.body('acl',l.session_hash,{...bound,scope,...data}),data};
  }
  function head(scope,selector,challenge) {
    const access_sha256=scope==='login'?null:sha(access(scope,selector).bytes);
    return wire.body('head',l.session_hash,{...bound,scope,selector,challenge,login_sha256,access_sha256});
  }
  return {login,login_sha256,access,head};
}
function partition(q,challenged) {
  fields(q,challenged?['session_hash','scope','selector','challenge']:['session_hash','scope','selector']);
  checkHash(q.session_hash);
  if(challenged) checkHash(q.challenge);
  requireTrue(['login','page','device'].includes(q.scope));
  if(q.scope==='login') requireTrue(q.selector===null);
  else if(q.scope==='device'||q.selector!==null) checkId(q.selector);
  return q;
}

function readOnlyLicense(source) {
  const core=source.ledger;
  for(const name of ['activeKeys','activeBansFor','effectiveExpiry','proState']) requireTrue(typeof core[name]==='function');
  const provenance=new WeakMap();
  const ledger=Object.freeze({
    activeKeys(subject,when) {
      const rows=sync(core.activeKeys(subject,when));
      requireTrue(Array.isArray(rows));
      return rows.map(row=>{
        const {lifecycle,plan,source,webEntitled}=row;
        const view=Object.freeze({lifecycle,plan,source,webEntitled});
        provenance.set(view,{when,expiry:sync(core.effectiveExpiry(row,when))});
        return view;
      });
    },
    effectiveExpiry(view,when) {
      const entry=provenance.get(view);
      requireTrue(entry && entry.when===when);
      return entry.expiry;
    },
    activeBansFor(subject,when) {
      const rows=sync(core.activeBansFor(subject,when));
      requireTrue(Array.isArray(rows));
      return rows.length?[true]:[];
    },
    proState(subject,when) {
      const {proActive,permanent,proUntil,pcMax,mobileMax}=sync(core.proState(subject,when));
      return {proActive,permanent,proUntil,pcMax,mobileMax};
    }
  });
  return Object.freeze({ledger,readMetadata:source.readMetadata.bind(source)});
}

function openLocalAuthority(cfg,{bootstrap=false,storeFence=null}={}) {
  let store;
  try {
    const wire=makeWire(cfg);
    const {readSessionByHash}=cfg;
    requireTrue(typeof readSessionByHash==='function' && typeof bootstrap==='boolean');
    const license=readOnlyLicense(cfg.license);
    // An isolated pilot can pin this existing pair of databases to its exact
    // approval. Generic or differently scoped instances must not open it.
    if(storeFence!==null) checkHash(storeFence);
    const identity=storeFence===null?wire.identity:sha(canon({authority:wire.identity,fence:storeFence}));
    store=openStore(cfg.root,identity,bootstrap);
    function apply(bytes,ownerApproval=null) {
      return bounded(()=>{
        const {e,digest}=wire.decode(bytes);
        const pilotBind=storeFence!==null&&e.action==='bind';
        let approval;
        if(pilotBind){
          approval={...fields(ownerApproval,['sha256','valid_until_unix','login_generation','acl_revision'])};
          checkHash(approval.sha256);positive(approval.valid_until_unix);
          positive(approval.login_generation);positive(approval.acl_revision);
          requireTrue(approval.sha256!==e.consent_sha256&&approval.sha256!==e.possession_sha256&&
            approval.sha256!==e.key_fingerprint&&approval.sha256!==e.op_id);
        }else requireTrue(ownerApproval===null);
        return store.write(db=>{
          const prior=get(db,'SELECT digest,result FROM operations WHERE op_id=?',e.op_id);
          if(prior){
            requireTrue(prior.digest===digest);
            if(pilotBind) requireTrue(get(db,'SELECT 1 FROM evidence WHERE digest=? AND device_id=? AND op_id=?',
              approval.sha256,e.device_id,e.op_id));
            // A replay is historical accounting only. It cannot repeat a mutation
            // or regenerate a grant, even if the original operation succeeded.
            return {ok:true,replayed:true,value:JSON.parse(prior.result)};
          }
          const time=now();
          requireTrue(e.at_unix<=time && time-e.at_unix<30 && (!pilotBind||time<approval.valid_until_unix));
          if(pilotBind) {
            const a=account(db,e.account_id);
            const l=get(db,'SELECT login_generation FROM logins WHERE login_id=? AND account_id=? AND active=1 AND channel=?',
              e.login_id,e.account_id,e.channel);
            requireTrue(l && l.login_generation===approval.login_generation && a.acl_revision===approval.acl_revision);
          }
          const value=mutate(db,e,readSessionByHash,license,wire);
          if(pilotBind) {
            requireTrue(now()<approval.valid_until_unix);
            one(db,'INSERT INTO evidence VALUES(?,?,?)',approval.sha256,e.device_id,e.op_id);
          }
          one(db,'INSERT INTO operations VALUES(?,?,?,?,?)',e.op_id,digest,e.action,time,canon(value));
          return {ok:true,replayed:false,value};
        });
      },refusal);
    }
    function publish(h) {
      return bounded(()=>{
        checkHash(h);
        return store.write(db=>{
          const {a,l}=liveLogin(db,h,readSessionByHash,wire.channel);
          const entitlement=entitled(db,a,license,wire);
          const start=now();
          const until=Math.min(start+20,Math.floor(l.http_expires_at_ms/1000),Math.floor(entitlement.valid_until_ms/1000));
          requireTrue(until>start);
          const serial=get(db,'UPDATE metadata SET serial=serial+1 WHERE singleton=1 RETURNING serial').serial;
          positive(serial);
          const p={commit_serial:serial,observed_at_unix:start,valid_until_unix:until,acl_revision:a.acl_revision,
            license_revision:entitlement.license_revision,revocation_sequence:a.revocation_sequence,tier:entitlement.tier};
          run(db,'DELETE FROM projections WHERE session_hash=?',h);
          run(db,'DELETE FROM floor.partitions WHERE session_hash=?',h);
          one(db,'INSERT INTO projections VALUES(?,?,?,?,?,?,?,?)',h,serial,start,until,p.acl_revision,p.license_revision,p.revocation_sequence,p.tier);
          const view=projection(wire,db,a,l,p);
          const save=(scope,selector,bytes)=>{
            const login=scope==='login';
            const pathKey=login?h:sha(canon({scope,selector,session_hash:h}));
            const role=login?'login':'acl';
            store.frame(role,pathKey,wire.seal(role,bytes));
            one(db,'INSERT INTO floor.partitions VALUES(?,?,?,?,?,?,?)',
              h,wire.channel,scope,selector??'',serial,view.login_sha256,login?null:sha(bytes));
          };
          save('login',null,view.login);
          let after=null,n=0;
          do {
            const {data,bytes}=view.access('page',after);
            save('page',after,bytes);
            n+=data.ids.length;
            after=data.has_more?data.ids.at(-1):null;
          } while(after!==null);
          const devices=db.prepare('SELECT device_id FROM devices WHERE account_id=? ORDER BY device_id').iterate(a.account_id);
          for(const row of devices) save('device',row.device_id,view.access('device',row.device_id).bytes);
          store.flush();
          // A crash before the paired commit may leave files ahead of their
          // anchors. The reader rejects the mismatch; a fresh publish repairs it.
          const end=now(), meta=readMeta(a,license,wire.pins);
          liveLogin(db,h,readSessionByHash,wire.channel);
          requireTrue(end>=start && end<until && meta.revision===p.license_revision && meta.validUntilMs>=until*1000);
          return {ok:true,commit_serial:serial,visible_count:n,valid_until_unix:until};
        });
      },refusal);
    }
    // Called by a private publisher on an already known active session. This
    // does not extend the login, infer a new binding, or authorize a request.
    function refresh(h) {
      return bounded(()=>{
        checkHash(h);
        const reuse=store.read(db=>{
          const {a}=liveLogin(db,h,readSessionByHash,wire.channel);
          const current=get(db,'SELECT * FROM projections WHERE session_hash=?',h);
          const meta=readMeta(a,license,wire.pins),time=now();
          if(!current || current.valid_until_unix<=time+5 || current.observed_at_unix>time ||
             current.valid_until_unix*1000>meta.validUntilMs || current.license_revision!==meta.revision ||
             current.revocation_sequence!==a.revocation_sequence || current.acl_revision!==a.acl_revision) return null;
          return {ok:true,reused:true,commit_serial:current.commit_serial,valid_until_unix:current.valid_until_unix};
        });
        return reuse??publish(h);
      },refusal);
    }
    function readCommittedCheckpoint(query,time) {
      return bounded(()=>{
        positive(time);requireTrue(Math.abs(time-now())<=5);
        return store.commit(partition(query,false),wire.channel);
      });
    }
    function askCurrentHead(query) {
      return bounded(()=>{
        const {scope,selector,challenge,session_hash:h}=partition(query,true);
        const body=store.read(db=>{
          const {a,l}=liveLogin(db,h,readSessionByHash,wire.channel);
          const p=get(db,'SELECT * FROM projections WHERE session_hash=?',h);
          const time=now();
          requireTrue(p && p.observed_at_unix<=time && time<p.valid_until_unix &&
            p.acl_revision===a.acl_revision && p.revocation_sequence===a.revocation_sequence &&
            p.license_revision===a.license_floor);
          const meta=readMeta(a,license,wire.pins);
          requireTrue(meta.revision===p.license_revision && meta.validUntilMs>=p.valid_until_unix*1000);
          // Reconstruct from the current authoritative relations. Never read the
          // signed file or take a proposed serial/digest from the checkpoint DB.
          return projection(wire,db,a,l,p).head(scope,selector,challenge);
        });
        return wire.seal('head',body);
      });
    }
    function readRevocations(id,after=0) {
      return bounded(()=>{
        checkId(id);count(after);
        return store.read(db=>db.prepare('SELECT account_id,sequence,action,device_id,binding_revision,login_id,reason,applied_at_unix '+
          'FROM revocations WHERE account_id=? AND sequence>? ORDER BY sequence LIMIT 32').all(id,after).map(x=>({...x})));
      });
    }
    const verifierConfig=wire.forVerifier({storage:store.storage,readCommittedCheckpoint,askCurrentHead,license});
    return Object.freeze({apply,publish,refresh,readRevocations,verifierConfig,close:store.close});
  } catch {store?.close();return null;}
}
module.exports={openLocalAuthority};
