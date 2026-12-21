'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {createDeletionV3,DAY,STEPS}=require('./account-deletion-v3.cjs');
function fixture(){
 let now=1_800_000_000_000;
 let saved=null, savesFail=false;
 let owner='subject-A';
 const touched=[];
 const make=()=>createDeletionV3({
   now:()=>now, read:()=>structuredClone(saved), write:(_account,before,value)=>{
     if(savesFail) throw Error('fixture write failed');
     a.deepEqual(saved,before);
     saved=structuredClone(value);
   },
   verifyRequest:async()=>({subject:owner}),
   currentSubject:async()=>owner,
 });
 const steps=Object.fromEntries(STEPS.map(id=>[id,async r=>{touched.push([id,r.subject]);return {ok:true};}]));
 return {make, steps, touched, tick:ms=>{now+=ms}, other:s=>{owner=s}, lockWrites:()=>{savesFail=true}};
}
const input={account:'fixture-user',confirmText:'注销'};
test('15 exact days and authenticated login strictly before the boundary cancels across restart',async()=>{
 const f=fixture(); const c=f.make();
 const r=await c.request(input);
 a.equal(r.executeAfter-r.requestedAt,15*DAY);
 f.tick(15*DAY-1);
 a.equal(f.make().onVerifiedLogin('fixture-user','subject-A').status,'cancelled');
 a.equal(f.make().status('fixture-user').status,'cancelled');
 f.tick(1); a.equal((await f.make().runDue('fixture-user',f.steps)).status,'not_due');
 a.deepEqual(f.touched,[]);
});
test('at exact boundary login does not cancel; every mandatory scope precedes final deletion',async()=>{
 const f=fixture();const c=f.make();await c.request(input);f.tick(15*DAY);
 a.equal(c.onVerifiedLogin('fixture-user','subject-A').status,'too_late');
 a.equal((await c.runDue('fixture-user',f.steps)).status,'executed');
 a.deepEqual(f.touched.map(x=>x[0]),STEPS);
 a.equal(STEPS.at(-1),'delete-account');
 a.equal((await f.make().runDue('fixture-user',f.steps)).status,'not_due');
});
test('required scope missing means no partial side effects',async()=>{
 const f=fixture();const c=f.make();await c.request(input);f.tick(15*DAY);
 delete f.steps['fingerprint-bindings'];
 a.equal((await c.runDue('fixture-user',f.steps)).status,'blocked');
 a.deepEqual(f.touched,[]);
});
test('account name reused by another subject cannot cancel or be cleared',async()=>{
 const f=fixture();const c=f.make();await c.request(input);f.other('subject-B');
 a.equal(c.onVerifiedLogin('fixture-user','subject-B').status,'no_match');
 f.tick(15*DAY);
 a.equal((await c.runDue('fixture-user',f.steps)).status,'blocked');
 a.deepEqual(f.touched,[]);
});
test('a failed cleanup blocks subsequent stages and successful stages are not replayed',async()=>{
 const f=fixture();let c=f.make();await c.request(input);f.tick(15*DAY);
 const step=f.steps['registration-ledger'];
 f.steps['registration-ledger']=async()=>({ok:false,noEffect:true});
 const r=await c.runDue('fixture-user',f.steps);
 a.equal(r.status,'incomplete');a.ok(!f.touched.some(x=>x[0]==='delete-account'));
 f.steps['registration-ledger']=step;
 c=f.make();a.equal((await c.runDue('fixture-user',f.steps)).status,'executed');
 a.equal(f.touched.filter(x=>x[0]==='fingerprint-bindings').length,1);
});
test('unpersisted login cancellation is not acknowledged',async()=>{
 const f=fixture();const c=f.make();await c.request(input);f.lockWrites();
 a.equal(c.onVerifiedLogin('fixture-user','subject-A').status,'blocked');
 a.equal(c.status('fixture-user').status,'pending');
});
test('successful cleanup with no final persisted receipt is never reported completed',async()=>{
 const f=fixture();const c=f.make();await c.request(input);f.tick(15*DAY);
 f.steps['delete-account']=async()=>{f.lockWrites();return {ok:true};};
 a.equal((await c.runDue('fixture-user',f.steps)).status,'uncertain');
 a.notEqual(c.status('fixture-user').status,'executed');
});
test('parallel sweep is excluded and an in-flight state blocks restart replay',async()=>{
 const f=fixture();const c=f.make();await c.request(input);f.tick(15*DAY);
 let entered,release;
 const began=new Promise(resolve=>entered=resolve), wait=new Promise(resolve=>release=resolve);
 f.steps['sessions']=async()=>{entered();await wait;return {ok:true};};
 const running=c.runDue('fixture-user',f.steps);
 await began;
 a.equal((await c.runDue('fixture-user',f.steps)).status,'in_progress');
 a.equal((await f.make().runDue('fixture-user',f.steps)).status,'uncertain');
 release();a.equal((await running).status,'executed');
});
test('unknown cleanup outcome stays uncertain and cannot automatically resume',async()=>{
 const f=fixture();const c=f.make();await c.request(input);f.tick(15*DAY);
 f.steps['sessions']=async()=>({ok:false});
 a.equal((await c.runDue('fixture-user',f.steps)).status,'uncertain');
 a.equal((await f.make().runDue('fixture-user',f.steps)).status,'uncertain');
 a.deepEqual(f.touched,[['disable-account','subject-A']]);
});
test('an already cancelled request does not block an ordinary login after its former deadline',async()=>{
 const f=fixture();const c=f.make();const first=await c.request(input);
 f.tick(15*DAY-1);
 a.equal(c.onVerifiedLogin(input.account,'subject-A').status,'cancelled');
 f.tick(2);
 const restarted=f.make();
 a.equal(restarted.onVerifiedLogin(input.account,'subject-A').status,'no_match');
 a.equal(restarted.status(input.account).status,'cancelled');
 const next=await restarted.request(input);
 a.equal(next.status,'pending');
 a.ok(next.requestedAt>first.executeAfter);
 a.equal(next.executeAfter-next.requestedAt,15*DAY);
 a.deepEqual(f.touched,[]);
});
test('after cleanup has started a retryable step is not shown as a fresh 15-day request',async()=>{
 const f=fixture();const c=f.make();const first=await c.request(input);f.tick(15*DAY);
 const cleanup=f.steps['registration-ledger'];
 f.steps['registration-ledger']=async()=>({ok:false,noEffect:true});
 a.equal((await c.runDue(input.account,f.steps)).status,'incomplete');
 const restarted=f.make();
 const expected={status:'cleanup_pending',requestedAt:first.requestedAt,executeAfter:first.executeAfter};
 a.deepEqual(restarted.status(input.account),expected);
 a.deepEqual(await restarted.request(input),expected);
 a.equal(restarted.onVerifiedLogin(input.account,'subject-A').status,'too_late');
 a.ok(!f.touched.some(([step])=>step==='delete-account'));
 f.steps['registration-ledger']=cleanup;
 a.equal((await restarted.runDue(input.account,f.steps)).status,'executed');
 a.deepEqual(f.touched.map(([step])=>step),STEPS);
});
test('a backwards clock correction cannot undo cleanup that has already started',async()=>{
 const f=fixture();const c=f.make();await c.request(input);f.tick(15*DAY);
 f.steps['registration-ledger']=async()=>({ok:false,noEffect:true});
 a.equal((await c.runDue(input.account,f.steps)).status,'incomplete');
 f.tick(-1);
 a.equal(f.make().onVerifiedLogin(input.account,'subject-A').status,'too_late');
 a.equal(f.make().status(input.account).status,'cleanup_pending');
});
test('a durable deadline claim survives a no-effect first step and backwards clock correction',async()=>{
 const f=fixture();const c=f.make();const first=await c.request(input);f.tick(15*DAY);
 const disable=f.steps['disable-account'];
 f.steps['disable-account']=async()=>({ok:false,noEffect:true});
 a.equal((await c.runDue(input.account,f.steps)).status,'incomplete');
 f.tick(-1);
 const restarted=f.make();
 a.equal(restarted.onVerifiedLogin(input.account,'subject-A').status,'too_late');
 a.deepEqual(restarted.status(input.account),{status:'cleanup_pending',requestedAt:first.requestedAt,executeAfter:first.executeAfter});
 a.deepEqual(f.touched,[]);
 f.steps['disable-account']=disable;
 a.equal((await restarted.runDue(input.account,f.steps)).status,'executed');
 a.deepEqual(f.touched.map(([step])=>step),STEPS);
});

test('only the current verified identity receives its existing request timestamp',async()=>{
 const f=fixture();const c=f.make();
 const first=await c.request(input);
 f.tick(DAY);
 a.deepEqual(await c.request(input),first,'same identity keeps its first deadline');
 f.other('subject-B');
 a.deepEqual(await c.request(input),{status:'blocked'},'a different subject must not receive the old receipt');
 a.equal(c.status(input.account).executeAfter,first.executeAfter,'the stored request is not replaced');
 a.deepEqual(f.touched,[]);
});

test('a repeated pending request still requires fresh verification',async()=>{
 let record=null,verification=true,calls=0;
 const c=createDeletionV3({
   now:()=>1_800_000_000_000,
   read:()=>record,write:(_name,_prior,next)=>{record=next;},
   verifyRequest:async()=>{calls++;return verification?{subject:'subject-A'}:null;},
   currentSubject:async()=> 'subject-A',
 });
 a.equal((await c.request(input)).status,'pending');
 verification=false;
 a.deepEqual(await c.request(input),{status:'blocked'});
 a.equal(calls,2);
 a.equal(record.status,'pending');
});
