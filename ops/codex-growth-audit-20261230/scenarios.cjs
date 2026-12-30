'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const { start,request,at,token,sha,applyRoot }=require('./runtime-fixture.cjs');
const {createLicenseCore}=require('../../server/ext/license-core');
const folder=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'growth-matrix-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
function license(t) {
  const dir=folder(t), lic=createLicenseCore({dir,allowEmptyState:true,registrationServerIPs:[],mirrorFile:path.join(dir,'mirror'),clock:()=>at});
  lic.registerSuccess('alice123','','',at); return {lic,dir};
}
test('HTTP invitation entry and code/bind/reward routes honestly expose missing modules at real interfaces',async t=>{
  const f=await start(t,{launched:true});
  assert.equal((await request(f.extPort,'/growth/activity')).status,503);
  for(const [route,body] of [['/growth/api/me',undefined],['/growth/api/bind',{code:'SELF-CODE'}],
    ['/growth/api/bind',{code:'DELETED-OWNER'}],['/growth/api/claim-permanent-pro',{}]]) {
    const r=await request(f.extPort,route,{body,user:'alice123'});
    assert.equal(r.status,503);assert.equal(r.out.ok,false);assert.equal(r.out.code,'GROWTH_UNAVAILABLE');
  }
  const many=await Promise.all(Array.from({length:6},()=>request(f.extPort,'/growth/api/bind',{body:{code:'REPEATED'},user:'alice123'})));
  assert.equal(many.every(r=>r.out.code==='GROWTH_UNAVAILABLE'),true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir,'data/points.json'))).users.bob12345.earn.balance,37);
});
test('HTTP campaign deadline minus/plus one second and default-disabled state are observed without changing the host clock',async t=>{
  const f=await start(t,{launched:true}),end=Date.parse('2030-01-02T00:00:00+08:00');
  await f.control({clock:end-1000});
  assert.equal((await request(f.extPort,'/growth/api/activity')).status,503);
  for(const time of [end,end+1000]){await f.control({clock:time});const r=await request(f.extPort,'/growth/api/activity');assert.equal(r.status,200);assert.equal(r.out.state,'ended');}
  const off=await start(t);assert.equal((await request(off.extPort,'/growth/api/activity')).out.state,'not_launched');
});
test('real HTTPS registration plus license registration persists an invitation intent and returns its partial failure',async t=>{
  const f=await start(t,{launched:true});
  const body={username:'newuser1',password:'Local1234',password2:'Local1234',inviteCode:'ABC00001'};
  const r=await request(f.regPort,'/api/register',{tls:true,body});
  assert.equal(r.out.ok,false);assert.equal(r.out.registrationComplete,true);assert.equal(r.out.invite.code,'GROWTH_UNAVAILABLE');
  const rows=fs.readFileSync(path.join(f.dir,'accounts.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows[0].invitation.code,'ABC00001');assert.equal(rows[0].invitation.pending,true);
  const login=await request(f.extPort,'/internal/license/login-check',{secret:true,body:{username:'newuser1',deviceCode:'new-computer',platform:'pc'}});
  assert.equal(login.out.allow,true);
  const retry=await request(f.regPort,'/api/register',{tls:true,body});assert.equal(retry.out.ok,false);
  assert.equal((await f.control({})).creates,1);
});
test('HTTPS competing registration requests cannot create two accounts for the same policy resources',async t=>{
  const f=await start(t);
  const bodies=['newuser1','newuser2'].map(username=>({username,password:'Local1234',password2:'Local1234'}));
  const rows=await Promise.all(bodies.map(body=>request(f.regPort,'/api/register',{tls:true,body})));
  assert.equal(rows.filter(r=>r.out.ok===true).length,1);assert.equal((await f.control({})).creates,1);
});
test('HTTP password recovery consumes one token, changes one account, revokes old sessions and preserves old API keys',async t=>{
  const f=await start(t);
  assert.equal(f.apiOk,true);assert.equal((await f.control({api:true})).ok,true);
  const before=fs.readFileSync(path.join(f.dir,'data/self-api-keys.json'),'utf8');
  const form=new URLSearchParams({t:token,password:'NewPassword123',password2:'NewPassword123',username:'bob12345'}).toString();
  const r=await request(f.shimPort,'/appeal/reset',{body:form,raw:true});
  assert.equal(r.status,200,JSON.stringify(r));assert.match(r.out,/旧会话已撤销/);
  const db=fs.readFileSync(path.join(f.dir,'mc/meshcentral.db'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(db.at(-1)._id,'user//alice123');assert.equal(db.at(-1).hash,sha('NewPassword123'));
  assert.equal(db.filter(u=>u._id==='user//bob12345').length,1);
  assert.equal((await request(f.extPort,'/points/api/me',{user:'alice123'})).status,401);
  const peer=await request(f.extPort,'/license/api/me',{user:'bob12345'});assert.equal(peer.status,200,JSON.stringify(peer));
  assert.equal((await f.control({api:true})).ok,true);assert.equal(fs.readFileSync(path.join(f.dir,'data/self-api-keys.json'),'utf8'),before);
  const state=JSON.parse(fs.readFileSync(path.join(f.dir,'shim/freeze.json')));
  assert.equal(state.accounts.alice123.frozen,false);assert.equal(state.accounts.bob12345.frozen,true);
  for(const kind of ['friends','forum','chat']){
    const saved=JSON.parse(fs.readFileSync(path.join(f.dir,kind+'-sessions.json'))),rows=kind==='forum'?saved:saved.sessions;
    assert.equal(rows.own,undefined);assert.ok(rows.peer);assert.doesNotMatch(JSON.stringify(saved),/accountBad|banned/);
  }
  assert.equal((await request(f.shimPort,'/appeal/reset',{body:form,raw:true})).status,400);
  assert.equal((await f.control({})).rootCalls,1);
});
test('HTTP expired recovery and unavailable remote session closure never claim success; cleanup retry does not reset twice',async t=>{
  const f=await start(t);
  const form=new URLSearchParams({t:token,password:'NewPassword123',password2:'NewPassword123'}).toString();
  await f.control({clock:at+60000});
  assert.equal((await request(f.shimPort,'/appeal/reset',{body:form,raw:true})).status,400);
  assert.equal((await f.control({})).rootCalls,0);
  await f.control({clock:at,failClose:true});
  const pending=await request(f.shimPort,'/appeal/reset',{body:form,raw:true});
  assert.equal(pending.status,503);assert.doesNotMatch(pending.out,/旧会话已撤销/);
  await f.control({failClose:false,failSocial:true});
  assert.equal((await request(f.shimPort,'/appeal/reset',{body:form,raw:true})).status,503);
  await f.control({failSocial:false});
  assert.equal((await request(f.shimPort,'/appeal/reset',{body:form,raw:true})).status,200);
  assert.equal((await f.control({})).rootCalls,1);
});
test('HTTP corrupt registration state or account database is preserved and returns an explicit failure',async t=>{
  const f=await start(t);
  fs.writeFileSync(path.join(f.dir,'register-state.json'),'{broken');
  const body={username:'newuser1',password:'Local1234',password2:'Local1234'};
  assert.equal((await request(f.regPort,'/api/register',{tls:true,body})).status,503);
  assert.equal((await f.control({})).creates,0);assert.equal(fs.readFileSync(path.join(f.dir,'register-state.json'),'utf8'),'{broken');
  fs.appendFileSync(path.join(f.dir,'mc/meshcentral.db'),'{torn\n');
  const r=await request(f.extPort,'/internal/license/recovery-credential-revision',{body:{username:'alice123'},secret:true});
  assert.equal(r.status,503);assert.match(fs.readFileSync(path.join(f.dir,'mc/meshcentral.db'),'utf8'),/\{torn/);
});
test('ordinary account has one shared 2 PC plus 2 mobile quota across keys with exactly one winner for a last slot',async t=>{
  const {lic}=license(t);
  lic.issueKey('alice123','d7','paid',at);
  for(const platform of ['pc','mobile']){
    assert.equal(lic.evaluate('alice123',at,{channel:'software',platform,deviceCode:platform+'1'}).allow,true);
    const pair=await Promise.all(['2','3'].map(id=>Promise.resolve().then(()=>lic.evaluate('alice123',at,{channel:'software',platform,deviceCode:platform+id}))));
    assert.equal(pair.filter(r=>r.allow).length,1);assert.equal(pair.find(r=>!r.allow).code,'G3');
    assert.equal(lic.evaluate('alice123',at,{channel:'software',platform,deviceCode:platform+'1'}).allow,true);
  }
});
test('Pro permits additional devices and expiry preserves bound devices while rejecting an additional ordinary slot',t=>{
  const {lic}=license(t);lic.grantProDays('alice123',1,'paid',at,{grantId:'pro-test'});
  for(const platform of ['pc','mobile'])for(let n=1;n<=5;n++)assert.equal(lic.evaluate('alice123',at,{channel:'software',platform,deviceCode:platform+n}).allow,true);
  for(const platform of ['pc','mobile']){
    for(let n=1;n<=5;n++)assert.equal(lic.evaluate('alice123',at+86400000,{channel:'software',platform,deviceCode:platform+n}).allow,true);
    assert.equal(lic.evaluate('alice123',at+86400000,{channel:'software',platform,deviceCode:platform+'new'}).code,'G3');
  }
});
test('approved replacement unbinds only the oldest same-class slot, is idempotent, and a replaced device cannot reoccupy a full quota',t=>{
  const {lic}=license(t);
  for(const platform of ['pc','mobile']){
    for(const n of [1,2])assert.equal(lic.evaluate('alice123',at,{channel:'software',platform,deviceCode:platform+n}).allow,true);
    const input={username:'alice123',platform,deviceCode:platform+'3',appealId:'fixture-review-'+platform};
    assert.equal(lic.executeRebind(input,at).ok,true);assert.equal(lic.executeRebind(input,at).alreadyBound,true);
    assert.equal(lic.evaluate('alice123',at,{channel:'software',platform,deviceCode:platform+'2'}).allow,true);
    assert.equal(lic.evaluate('alice123',at,{channel:'software',platform,deviceCode:platform+'1'}).code,'G3');
  }
});
test('failed slot persistence rolls back, restart uses durable slots, and corrupted license bytes are never rewritten',t=>{
  const {lic,dir}=license(t);const initial=fs.readFileSync(lic._file,'utf8');
  const rename=fs.renameSync; t.mock.method(fs,'renameSync',(a,b)=>{if(b===lic._file)throw Error('fixture disk failure');return rename(a,b);});
  assert.throws(()=>lic.evaluate('alice123',at,{channel:'software',platform:'pc',deviceCode:'new'}));
  assert.equal(fs.readFileSync(lic._file,'utf8'),initial);t.mock.restoreAll();
  assert.equal(lic.evaluate('alice123',at,{channel:'software',platform:'pc',deviceCode:'one'}).allow,true);
  assert.equal(lic.evaluate('alice123',at,{channel:'software',platform:'pc',deviceCode:'two'}).allow,true);
  const next=createLicenseCore({dir,clock:()=>at,mirrorFile:path.join(dir,'mirror')});
  assert.equal(next.evaluate('alice123',at,{channel:'software',platform:'pc',deviceCode:'three'}).code,'G3');
  fs.writeFileSync(lic._file,'{broken');assert.throws(()=>createLicenseCore({dir}));
  assert.equal(fs.readFileSync(lic._file,'utf8'),'{broken');
});
test('two independent frozen license writers reproduce stale snapshots and establish the single-writer design gap',t=>{
  const {lic,dir}=license(t);const other=createLicenseCore({dir,clock:()=>at,mirrorFile:path.join(dir,'mirror')});
  assert.equal(lic.evaluate('alice123',at,{channel:'software',platform:'pc',deviceCode:'one'}).allow,true);
  assert.equal(other.evaluate('alice123',at,{channel:'software',platform:'pc',deviceCode:'two'}).allow,true);
  const latest=createLicenseCore({dir,clock:()=>at,mirrorFile:path.join(dir,'mirror')});
  const state=JSON.stringify(latest.state());
  assert.equal(state.includes(sha('two')),true);
  assert.equal(state.includes(sha('one')),false); // Observed gap, never labelled a passed product invariant.
});
test('actual root writer receipt reconciles a committed operation without a second password application',async t=>{
  const dir=folder(t);fs.mkdirSync(path.join(dir,'mc'));fs.mkdirSync(path.join(dir,'shim'));
  const db=path.join(dir,'mc/meshcentral.db'),file=path.join(dir,'shim/appeals.json'),spool=path.join(dir,'spool.json');
  const user={_id:'user//alice123',type:'user',creation:1,salt:'old',hash:'old'};
  fs.writeFileSync(db,JSON.stringify(user)+'\n');
  fs.writeFileSync(file,JSON.stringify({appeals:[{id:'reconcile',key:'alice123',username:'alice123',status:'approved',token,tokenPurpose:'password-reset',tokenIssuedAt:at-1,tokenExpiresAt:at+60000}]}));
  const reader=require('../../server/loginshim/credential-reset-receipt.cjs');
  let applied=0;
  const flow=require('../../server/loginshim/password-reset-flow.cjs').createPasswordResetFlow({file,now:()=>at,
    select:(data,tok)=>data.appeals.find(a=>a.token===tok&&a.status==='approved'),
    hashPassword:async()=>({salt:'new',hash:'new'}),applyPassword:async input=>{
      applied++;fs.writeFileSync(spool,JSON.stringify({username:input.username,salt:input.salt,hash:input.hash,
        operationId:input.operationId,expectedRevision:reader.readCredentialResetState(db,'alice123').revision}),{mode:0o600});
      assert.equal((await applyRoot(dir,spool)).status,0);return {ok:false}; // Root committed, transport lost the receipt.
    },
    reconcilePassword:(user,context)=>reader.readCredentialResetState(db,user,context.operationId),
    revokeSessions:async()=>({ok:true,allRevoked:true}),clearFreeze:async()=>({ok:true}),
  });
  const run=()=>flow.run({token,password:'Password123',password2:'Password123'});
  assert.equal((await run()).ok,false);const after=fs.readFileSync(db,'utf8');
  assert.equal((await run()).ok,true);assert.equal(applied,1);assert.equal(fs.readFileSync(db,'utf8'),after);
});
