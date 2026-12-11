'use strict';
// Isolated reference implementation for the known fixture schema only. No service integration.
const test=require('node:test'), assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createDeletionCoordinator}=require('../account-deletion/coordinator');
const owner={user:'fixture-owner',role:'owner',source:'management-session',recentPasswordVerified:true};
const target='fixture-a', other='fixture-b', DAY=86400000;
function setup(t) {
  let time=1900000000000; const dir=fs.mkdtempSync(path.join(os.tmpdir(),'w7-del-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'fixture.json');
  const people=[target,other,owner.user,'fixture-service-1','fixture-service-2'];
  const map=fn=>Object.fromEntries(people.map(x=>[x,fn(x)]));
  const initial={accounts:map(x=>({username:x,profile:'synthetic-profile',credential:'fixture-not-a-secret',login:true})),rights:map(x=>['synthetic-token','synthetic-refresh','synthetic-api','synthetic-remote','synthetic-member','synthetic-pro']),devices:map(x=>['pc','mobile']),friends:[[target,other]],shares:[[target,other],[other,target]],pendingFriends:[[other,target]],orders:[{case:'fixture-case',owner:target,status:'refund-pending',amount:15}],appeals:[{owner:target,case:'fixture-appeal',status:'open'}],points:map(x=>7),search:people.slice(),dead:{},receipts:{}};
  const read=()=>JSON.parse(fs.readFileSync(file,'utf8')); const write=s=>{fs.writeFileSync(file+'.tmp',JSON.stringify(s));fs.renameSync(file+'.tmp',file)};write(initial);
  function mutate(step,fn){return async ({stableId:id,idempotencyKey:k})=>{const s=read();if(s.receipts[k])return s.receipts[k];const r=fn(s,id);const result={ok:true,receiptId:k,count:r.count, ...r};s.receipts[k]=result;write(s);return result}}
  const auth={snapshot:async id=>{const a=read().accounts[id];return a&&{stableId:id,username:a.username,protected:[owner.user,'fixture-service-1','fixture-service-2'].includes(id),version:'fixture-v1',ready:true,impact:['credentials','devices','account','cases']}},
  protect:mutate('protect',(s,id)=>{s.accounts[id].login=false;return{count:1}}),
  revoke:mutate('revoke',(s,id)=>{const count=s.rights[id].length;s.rights[id]=[];return{count}}),
  settle:mutate('settle',(s,id)=>{const rows=[...s.orders,...s.appeals].filter(x=>x.owner===id);for(const row of rows)delete row.owner;s.points[id]=0;return {count:rows.length,retained:rows.map(x=>({category:x.case,basis:'synthetic-open-case',purpose:'fixture-only',access:'case-team',expiresAt:time+90*DAY}))}}),
  unlink:mutate('unlink',(s,id)=>{let count=s.devices[id].length;s.devices[id]=[];for(const name of ['friends','shares','pendingFriends']){const left=s[name].filter(pair=>!pair.includes(id));count+=s[name].length-left.length;s[name]=left}return{count}}),
  purge:mutate('purge',(s,id)=>{delete s.accounts[id];delete s.points[id];s.search=s.search.filter(u=>u!==id);s.dead[id]=true;return{count:1}}),
  reconcile:mutate('reconcile',(s,id)=>({count:0,backupResurrectionBlocked:!!s.dead[id],invariants:{activeLogin:+!!s.accounts[id]?.login,activeTokens:s.rights[id].length,activeRemote:s.rights[id].filter(x=>x.includes('remote')).length,activeShares:s.shares.filter(p=>p.includes(id)).length,activeSlots:s.devices[id].length,unjustifiedPersonalData:+s.search.includes(id),lostObligations:+!s.orders.some(x=>x.case==='fixture-case'&&x.amount===15&&x.status==='refund-pending'),thirdPartyDamage:+(JSON.stringify(s.accounts[other])!==JSON.stringify(initial.accounts[other]))}})),
  restore:mutate('restore',(s,id)=>{s.accounts[id].login=false;return{count:1,oldAuthorizationRestored:false}})};
  const opts={dir,authority:auth,owner:owner.user,now:()=>time};return{dir,read,opts,co:createDeletionCoordinator(opts),advance:d=>time+=d};
}
const confirm=p=>({planId:p.planId,target,confirmName:target,reason:'fixture-only',authorityBasis:'isolated-fixture-contract'});
test('AD-F1 owner and two reserved fixture identities cannot enter deletion',async t=>{const f=setup(t);for(const id of [owner.user,'fixture-service-1','fixture-service-2'])await assert.rejects(f.co.preflight(owner,id),{code:'PROTECTED_OR_UNVERIFIED_TARGET'});assert.deepEqual(f.read().receipts,{})});
test('AD-F2 separate plans for one target deduplicate across confirmation; actual isolated receipts and third-party invariants',async t=>{const f=setup(t);const plans=await Promise.all([f.co.preflight(owner,target),f.co.preflight(owner,target)]);const confirmed=await Promise.all(plans.map(p=>f.co.confirm(owner,confirm(p))));assert.equal(confirmed[0].operationId,confirmed[1].operationId);
const id=confirmed[0].operationId;let s=f.read();assert.equal(s.accounts[target].login,false);assert.deepEqual(s.rights[target],[]);assert.equal(s.rights[other].length,6);assert.deepEqual(s.devices[target],[]);assert.deepEqual(s.devices[other],['pc','mobile']);for(const n of ['friends','shares','pendingFriends'])assert.equal(s[n].length,0);assert.equal(s.orders[0].amount,15);assert.equal(s.orders[0].status,'refund-pending');assert.equal(s.appeals[0].status,'open');assert.equal(s.orders[0].owner,undefined);assert.equal(s.points[target],0);
f.advance(7*DAY-1);assert.equal((await f.co.execute(owner,id)).state,'RECOVERY_WINDOW');f.advance(1);const fresh=createDeletionCoordinator(f.opts);const result=await fresh.execute(owner,id);assert.equal(result.state,'CLOSED_WITH_RESTRICTED_RETENTION');assert.deepEqual(Object.fromEntries(Object.entries(result.results).map(([k,v])=>[k,v.count])),{protect:1,revoke:6,settle:2,unlink:6,purge:1,reconcile:0});s=f.read();assert.equal(s.accounts[target],undefined);assert(!s.search.includes(target));assert(s.dead[target]);assert(s.accounts[other].login);assert(!JSON.stringify(result).includes('fixture-not-a-secret'));await assert.rejects(fresh.restore(owner,id),{code:'RESTORE_FORBIDDEN'});});
test('AD-F3 recovery cancels before purge without reinstating old rights',async t=>{const f=setup(t);const op=await f.co.confirm(owner,confirm(await f.co.preflight(owner,target)));assert.equal((await f.co.restore(owner,op.operationId)).state,'CANCELED');assert.deepEqual(f.read().rights[target],[]);assert(f.read().accounts[target]);});
const {createDeletionHttp}=require('../account-deletion/http');
test('AD-HTTP owner preflight, confirm, status, recovery; disabled service and non-owner sessions',async t=>{
  const f=setup(t),http=require('node:http');
  const make=(coordinator)=>createDeletionHttp({owner:owner.user,coordinator,
    authenticate:req=>req.headers['x-fixture-session']==='owner'?{user:owner.user,ownerSession:true}:null,
    verifyPassword:(u,p)=>u===owner.user&&p==='fixture-confirm',
    readBody:async req=>{let b='';for await(const chunk of req)b+=chunk;return JSON.parse(b)},
    reply:(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body))}});
  const active=make(f.co),inactive=make(null);let enabled=true;
  const srv=http.createServer((req,res)=>(enabled?active:inactive)(req,res,req.url));
  await new Promise((resolve,reject)=>srv.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>{srv.closeAllConnections();return new Promise(resolve=>srv.close(resolve))});
  const run=async(action,b={},session='owner')=>{const r=await fetch('http://127.0.0.1:'+srv.address().port+'/admin/api/w7/deletion/'+action,{method:'POST',headers:{'x-fixture-session':session},body:JSON.stringify({password:'fixture-confirm',...b})});return [r.status,await r.json()]};
  for(const role of ['admin','support','reviewer','ai','api'])assert.equal((await run('preflight',{target},role))[0],403);
  assert.equal((await run('preflight',{target,password:'invalid'}))[0],401);
  enabled=false;assert.deepEqual(await run('preflight',{target}),[503,{ok:false,code:'AUTHORITY_MAPPING_UNAVAILABLE'}]);enabled=true;
  const [a,p]=await run('preflight',{target});assert.equal(a,200);assert(p.planId);
  assert.equal((await run('confirm',{planId:p.planId}))[0],400);
  const [b,op]=await run('confirm',{...confirm(p),immediatePersonalDeletion:true});assert.equal(b,200);assert.equal(op.state,'RECOVERY_WINDOW');
  const input={operationId:op.operationId};assert.equal((await run('status',input))[1].state,'RECOVERY_WINDOW');assert.equal((await run('restore',input))[1].state,'CANCELED');assert.deepEqual(f.read().rights[target],[]);
});
