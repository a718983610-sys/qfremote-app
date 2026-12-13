'use strict';
// Safe temporary store fixtures and the actual two read-only route bodies.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createProfileCore}=require('./profile-core');
const reviewModule=require('./profile-review');
const server=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
const now=Date.UTC(2026,11,13,15);
const acct='fixture';
const pending={id:'pm_4',username:acct,kind:'nickname',status:'rejected',nicknameSnapshot:'样例原文',
  category:'样例类别',appealStatus:'pending',appealedAt:now,createdAt:now};
const ledger={seq:4,items:[pending]};
const down='PROFILE_LEDGER_UNAVAILABLE';
function setup(t){
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'qf-profile-ledger-'));
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true}));
  const calls=[];
  return {dataDir, mod:path.join(dataDir,'profile-mod.json'), calls,
    open(extra={}){return createProfileCore({dataDir,reviewModule,log:e=>calls.push(e),
      events:{enqueue:()=>calls.push('enqueue'),resolve:()=>calls.push('resolve')},
      imageMod:()=>{calls.push('image-review');return {usable:true};},...extra});}};
}
function route(core,endpoint){
  const first=server.indexOf("if (req.method === 'GET' && p === '"+endpoint+"')");
  assert.ok(first>=0);
  // Supports the legacy one-line user route as a negative control.
  const opening=server.indexOf('\n',first);
  const chunk=server.slice(first,
    /\)\s*\{\s*$/.test(server.slice(first,opening)) ? server.indexOf('\n      }',opening)+8 : opening);
  const run=new Function('req','p','res','profileCore','sendJson','me','u',chunk);
  return run({method:'GET'},endpoint,{},core,(_,status,json)=>({status,json}),acct,new URL('https://fixture.invalid'+endpoint));
}
function assertUnavailable(core){
  for(const endpoint of ['/admin/api/profile-appeals','/profile/mod/records']){
    const result=route(core,endpoint);
    assert.equal(result?.status,503);
    assert.equal(result?.json?.code,down);
    assert.equal(result?.json?.ok,false);
    assert.ok(!Object.hasOwn(result.json,'appeals')&&!Object.hasOwn(result.json,'records'));
  }
}
test('partial JSON is preserved in place and neither read route invents an empty queue across two boots',t=>{
  const x=setup(t);
  const original=Buffer.from('{"seq":4,"items":[{"id":"pm_4"');
  fs.writeFileSync(x.mod,original);
  for(let boot=0;boot<2;boot++){
    assertUnavailable(x.open());
    assert.deepEqual(fs.readFileSync(x.mod),original);
  }
  assert.equal(x.calls.filter(v=>v?.ev==='profile-review-ledger-unavailable').length,2);
  assert.ok(!JSON.stringify(x.calls).includes(x.dataDir));
});
test('review writes and maintenance fail without moving the existing profile or consuming review work',async t=>{
  const x=setup(t);
  const original='{"seq":4,"items":null}';
  fs.writeFileSync(x.mod,original);
  const profiles=path.join(x.dataDir,'profiles.json');
  const stored=JSON.stringify({users:{[acct]:{nickname:'原称呼',updatedAt:1}}});
  fs.writeFileSync(profiles,stored);
  const core=x.open();
  for(const out of [await core.submit(acct,{nickname:'新称呼'},now),await core.submit(acct,{nickname:null},now),
    core.appeal(acct,'pm_4','样例',now),core.decideAppeal('pm_4','approve','', 'fixture',now)]){
    assert.equal(out.status,503);
    assert.equal(out.json.code,down);
  }
  assert.equal(core.cleanupSnapshots(now),0);
  assert.throws(()=>core.migrateProfile(acct,'fixture2'),{code:down});
  assert.ok(!x.calls.some(v=>typeof v==='string'));
  assert.equal(fs.readFileSync(x.mod,'utf8'),original);
  assert.equal(fs.readFileSync(profiles,'utf8'),stored);
  assert.equal(core.viewOf(acct).nickname,'原称呼');
});
for(const [name,retained] of [
  ['a prior isolation copy',x=>x.mod+'.corrupt-previous'],
  ['an incomplete replacement',x=>x.mod+'.tmp'],
  ['a retained moderation snapshot',x=>path.join(x.dataDir,'avatars-mod','pm_4.img')]
]){
  test('an absent ledger with '+name+' is not a clean startup',t=>{
    const x=setup(t), file=retained(x);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'fixture bytes');
    assertUnavailable(x.open());
    assert.equal(fs.existsSync(x.mod),false);
    assert.equal(fs.readFileSync(file,'utf8'),'fixture bytes');
  });
}
test('shape validation rejects an invalid counter and truncated rows without rewriting either',t=>{
  for(const snapshot of [{seq:-1,items:[]},{seq:Number.MAX_SAFE_INTEGER,items:[]},{seq:4,items:[null]},{seq:3,items:[pending]},{seq:4,items:[pending,pending]}]){
    const x=setup(t),original=JSON.stringify(snapshot);
    fs.writeFileSync(x.mod,original);
    assertUnavailable(x.open());
    assert.equal(fs.readFileSync(x.mod,'utf8'),original);
  }
});
test('unreadable source is not renamed or reinitialized',t=>{
  const x=setup(t);
  fs.mkdirSync(x.mod);
  fs.writeFileSync(path.join(x.mod,'preserve'),'fixture');
  assertUnavailable(x.open());
  assert.equal(fs.readFileSync(path.join(x.mod,'preserve'),'utf8'),'fixture');
});
test('existing restriction and validation decisions are not replaced by the storage state',async t=>{
  const x=setup(t);
  fs.writeFileSync(x.mod,'broken');
  const restricted=x.open({accountStatus:()=>({frozen:true})});
  assert.equal((await restricted.submit(acct,{nickname:'普通'},now)).json.code,'ACCOUNT_RESTRICTED');
  assert.equal((await x.open().submit(acct,{},now)).json.code,'VALIDATION');
  assert.equal((await x.open().submit(acct,{nickname:'普通'},now)).json.code,down);
});
test('both existing snapshot routes distinguish unavailable ledger from a missing image',t=>{
  const x=setup(t);
  function snapshot(core,name){
    const marker="if (req.method === 'GET' && "+name+") {";
    const first=server.indexOf(marker);
    assert.ok(first>=0);
    const chunk=server.slice(first,server.indexOf('\n      }',first)+8);
    const run=new Function('req','res','profileCore','sendJson','decSeg',name,chunk);
    return run({method:'GET'},{},core,(_,status,json)=>({status,json}),value=>value,[null,'pm_4']);
  }
  for(const name of ['pmShotM','admSnapM']){
    fs.writeFileSync(x.mod,JSON.stringify(ledger));
    assert.equal(snapshot(x.open(),name).status,404);
    fs.writeFileSync(x.mod,'broken');
    const outage=snapshot(x.open(),name);
    assert.equal(outage.status,503);
    assert.equal(outage.json.code,down);
  }
});
test('missing fresh ledger is empty, after a valid restoration restart both routes serve real retained records',async t=>{
  const x=setup(t), fresh=x.open();
  assert.deepEqual(route(fresh,'/admin/api/profile-appeals'),{status:200,json:{ok:true,appeals:[]}});
  const write=await fresh.submit(acct,{nickname:'普通称呼'},now);
  assert.equal(write.status,200);
  assert.equal(JSON.parse(fs.readFileSync(x.mod,'utf8')).items.length,1);
  // The operator's replacement is emulated only with this temporary fixture.
  fs.writeFileSync(x.mod+'.corrupt-retained','operator preserved old bytes');
  fs.writeFileSync(x.mod,JSON.stringify(ledger));
  const loaded=x.open();
  const queue=route(loaded,'/admin/api/profile-appeals');
  const personal=route(loaded,'/profile/mod/records');
  assert.equal(queue.status,200);assert.equal(queue.json.appeals[0].nickname,'样例原文');
  assert.equal(personal.status,200);assert.equal(personal.json.records[0].id,'pm_4');
});
