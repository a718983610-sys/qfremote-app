'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
const {setup,device}=require('./control-fixture.cjs');

const click={kind:'click',opId:'first',x:2,y:3};
test('LEA HTTP to a real bridge socket keeps the private credential inside the service, stops legacy replay and reuses a connection',async t=>{
  const {issue,call,b,binding,writes}=await setup(t);
  const {key}=await issue();
  const start=await call('/control/connect',key,null,{});
  assert.equal(start.status,200,JSON.stringify(start));
  assert.equal(start.channel,'video',JSON.stringify(start));
  const id=start.control_id;
  assert.ok(id && !JSON.stringify(start).includes(binding.token));
  assert.ok(!JSON.stringify(start).includes('observeToken'));
  const resume=await call('/control/connect',key,null,{});
  assert.equal(resume.reused,true);
  assert.equal(resume.control_id,id);
  assert.equal((await call('/control/keepalive',key,id,{})).lease_ms,120000);
  assert.equal((await call('/control/input',key,'old',click)).status,409);
  assert.equal((await call('/control/input',key,id,{...click,device_id:'other'})).status,403);
  const before=writes.length;
  const sent=await call('/control/input',key,id,click);
  assert.equal(sent.status,202,JSON.stringify(sent));
  assert.equal(sent.hostReceipt,false);
  assert.equal((await call('/control/input',key,id,click)).status,409);
  assert.equal(writes.length,before+3); // move, press, release
  assert.equal((await call('/me',key)).record.quota_used,1);
  assert.equal((await call('/control/close',key,id,{})).closed,true);
  assert.equal(b.session,null);
  assert.equal((await call('/control/input',key,id,{...click,opId:'new'})).status,409);
});

test('live Pro stream switches to ordinary frames at plan expiry and revocation terminates the old stream on rotation',async t=>{
  const {issue,call,b,state,tile,routes}=await setup(t);
  const {key,key_id}=await issue();
  const start=await call('/control/connect',key,null,{});
  const id=start.control_id;
  assert.equal(start.channel,'video',JSON.stringify(start));
  const stream=await call('/control/stream',key,id,null,true);
  assert.equal(stream.status,200);
  const reader=stream.body.getReader();
  b.session.kvm._feedBinary(tile());
  assert.match(new TextDecoder().decode((await reader.read()).value),/"type":"frame"/);
  state.pro={proUntil:1};
  routes.controls.review();
  await reader.closed.catch(()=>{});
  assert.equal((await call('/control/keepalive',key,id,{})).channel,'snapshot');
  assert.equal((await call('/control/stream',key,id)).status,409);
  b.session.kvm._feedBinary(tile());
  assert.equal((await call('/control/frame',key,id)).frame.current,true);
  state.pro={permanent:true};
  assert.equal((await call('/control/keepalive',key,id,{})).channel,'video');
  const next=await call('/control/stream',key,id,null,true);
  const pump=next.body.pipeTo(new WritableStream()).catch(()=>{});
  const replacement=await call('/keys',null,null,{replace_key_id:key_id});
  assert.equal(replacement.status,200);
  await pump;
  assert.equal((await call('/control/keepalive',key,id,{})).status,401);
  assert.equal((await call('/control/input',replacement.key,id,click)).status,409);
  assert.equal((await call('/control/connect',replacement.key,null,{device_id:device})).channel,'video');
});

test('permission changes apply to a live connection and release a held key',async t=>{
  const {call,issue,b,routes}=await setup(t);
  const {key}=await issue();
  const id=(await call('/control/connect',key,null,{})).control_id;
  const settings=items=>call('/permissions',null,null,{items});
  assert.equal((await settings({mouse:false,video:false})).status,200);
  assert.equal((await call('/control/input',key,id,click)).status,403);
  assert.equal(routes.controls.rows().length,0);
  assert.equal((await call('/control/input',key,id,{kind:'key-down',code:65,opId:'hold'})).status,202);
  assert.equal(b.session.snapshotControl.held.size(),1);
  await settings({keyboard:false});
  for(let i=0;i<20 && b.session;i++) await delay(10);
  assert.equal(b.session,null);
  await settings({mouse:true,keyboard:true});
  const renewed=(await call('/control/connect',key,null,{})).control_id;
  assert.equal((await call('/control/input',key,renewed,click)).status,202);
});

test('missing, ambiguous, insecure or cross-account bindings cannot reach the socket',async t=>{
  const {call,issue,b,binding,save,bindingsFile}=await setup(t);
  const {key}=await issue();
  for (const rows of [[],[binding,binding],[{...binding,account:'bob'}],[{...binding,deviceId:'b'.repeat(64)}]]) {
    save(rows);
    assert.equal((await call('/control/connect',key,null,{})).status,503);
  }
  save([binding]);
  fs.chmodSync(bindingsFile,0o644);
  assert.equal((await call('/control/connect',key,null,{})).status,503);
  assert.equal(b.session,null);
});

test('API can use a verified live keyboard before first pixels, then receives the first actual picture', {timeout:4500},async t=>{
  const {issue,call,b,tile}=await setup(t);
  const {key}=await issue();
  const factory=b.kvmFactory;
  let deliver;
  b.kvmFactory=opts=>{
    const k=factory(opts);
    const feed=k._feedBinary.bind(k);
    k._feedBinary=()=>{};
    k.settleInitialFrame=async()=>{throw new Error('must not block on first picture');};
    deliver=()=>{k._feedBinary=feed; feed(tile());};
    return k;
  };
  const start=await call('/control/connect',key,null,{});
  assert.equal(start.status,200,JSON.stringify(start));
  assert.equal(start.initial_frame_complete,false);
  const id=start.control_id;
  const empty=await call('/control/frame',key,id);
  assert.equal(empty.status,409);
  assert.ok(!empty.frame);
  for (const lock of [true,null]) {
    b.session.kvm.inputLocked=lock;
    const refused=await call('/control/input',key,id,{kind:'key',opId:'lock-'+lock,code:65});
    assert.equal(refused.status,409);
    assert.equal(refused.code,lock?'QFR_INPUT_LOCKED':'QFR_INPUT_LOCK_UNKNOWN');
  }
  assert.equal((await call('/me',key)).record.quota_used,0);
  b.session.kvm.inputLocked=false;
  const sent=await call('/control/input',key,id,{kind:'key',opId:'early',code:65});
  assert.equal(sent.status,202,JSON.stringify(sent));
  deliver();
  const frame=await call('/control/frame',key,id);
  assert.equal(frame.frame.current,true);
  assert.equal(frame.frame.complete,true);
  await call('/control/close',key,id,{});
});

test('console login links a licensed PC without a token registry, rejects a wrong slot and tears down on expiry',async t=>{
  const {call,issue,b,binding,state,grantFile,grants,routes}=await setup(t,{automatic:true});
  const bind=hash=>call('/devices/'+device+'/rebind',null,null,{account_id:'alice',binding_epoch:1,license_pc_hash:hash});
  assert.equal((await bind('b'.repeat(64))).status,200);
  const {key}=await issue();
  assert.equal((await call('/control/connect',key,null,{})).code,'QFR_BRIDGE_NOT_BOUND');
  assert.equal((await bind(binding.deviceId)).status,200);
  const opened=await call('/control/connect',key,null,{});
  assert.equal(opened.channel,'video',JSON.stringify(opened));
  const id=opened.control_id;
  const tid=b.session.tokenId;
  assert.match(tid,/^lea_/);
  assert.equal(b.tokens.findById(tid),null);
  assert.equal(grants.find(tid).boundNodeId,binding.nodeId);
  assert.equal(grants.find(tid,Date.now()+5100),null);
  const data=fs.readFileSync(grantFile,'utf8');
  assert.ok(!data.includes(key) && !JSON.stringify(opened).includes(tid));
  assert.equal((await call('/control/input',key,id,click)).status,202);
  state.disabled=true;
  routes.controls.review();
  for(let i=0;i<50 && grants.find(tid);i++) await delay(10);
  assert.equal(grants.find(tid),null);
  assert.equal(b.session,null);
  assert.equal((await call('/control/connect',key,null,{})).status,503);
});

test('a local lease works only on a private socket and is invalidated by file replacement or tampering',async t=>{
  const {grants,grantFile,binding}=await setup(t,{automatic:true});
  const tokenId='lea_'+'c'.repeat(32);
  const token=tokenId+'.'+'f'.repeat(64);
  const row={...binding,tokenId,token,keyId:'k1'};
  grants.publish([row]);
  const req={method:'POST',url:'/session/open',socket:{},headers:{authorization:'Bearer '+token}};
  assert.equal(grants.verify(req,token).id,tokenId);
  assert.equal(grants.verify({...req,url:'/whitelist'},token),null);
  assert.equal(grants.verify({...req,socket:{remoteAddress:'127.0.0.1'}},token),null);
  assert.equal(grants.verify({...req,headers:{}},token),null);
  assert.equal(grants.find(tokenId).account,'alice');
  fs.writeFileSync(grantFile,fs.readFileSync(grantFile,'utf8').slice(0,-2)+'zz');
  assert.equal(grants.find(tokenId),null);
  grants.publish([row]);
  assert.equal(grants.find(tokenId).account,'alice');
  grants.publish([]);
  assert.equal(grants.find(tokenId),null);
  grants.publish([row]);
  fs.chmodSync(grantFile,0o644);
  assert.equal(grants.find(tokenId),null);
});

test('the last numbered operation stays queryable after its quota closes video and the host slot', {timeout:7500},async t=>{
  const {issue,call,b,routes,link}=await setup(t,{numbered:true,plan:()=>({quotaLimit:1,planId:'one'})});
  const {key}=await issue();
  const opened=await call('/control/connect',key,null,{});
  assert.equal(opened.numbered_input,true);
  const id=opened.control_id;
  const hostOps=[];
  b.session.kvm.relay.sendText=async line=>{
    hostOps.push(JSON.parse(line));
    return {status:'SENT_ACCEPTED'};
  };
  // Run a real authority pass after the debit but before sending to the bridge.
  const send=link.input;
  link.input=(...args)=>{routes.controls.review();return send(...args);};
  const sent=await call('/control/input',key,id,{opId:'last',kind:'key',code:65});
  assert.equal(sent.status,202,JSON.stringify(sent));
  assert.equal(sent.pending,true);
  assert.equal(sent.quota_remaining,0);
  assert.equal((await call('/control/input',key,id,click)).status,402);
  assert.equal((await call('/control/stream',key,id)).status,402);
  assert.equal((await call('/control/receipt?opId=last',key,id)).status,202);
  assert.equal(hostOps.length,1);
  assert.equal(b.noteHostReceipt({opId:hostOps[0].opId,qfHostReceipt:true,host:true,status:'executed',accepted:true}).ok,true);
  for(let i=0;i<100 && b.session;i++) await delay(20);
  assert.equal(b.session,null);
  assert.equal(routes.controls.rows().length,0);
  const settled=await call('/control/receipt?opId=last',key,id);
  assert.equal(settled.status,200,JSON.stringify(settled));
  assert.equal(settled.hostReceipt,true);
  assert.equal(settled.opId,'last');
  assert.equal((await call('/control/receipt?opId=last',key,'other')).status,409);
  assert.notEqual((await call('/control/receipt?opId=absent',key,id)).status,200);
  assert.equal((await call('/control/close',key,id,{})).closed,true);
  assert.equal((await call('/control/receipt?opId=last',key,id)).status,409);
});

test('the operation ceiling retires the full connection before reuse without charging or replaying',async t=>{
  const {issue,call,b,link,writes}=await setup(t);
  const {key}=await issue();
  const opened=await call('/control/connect',key,null,{});
  const first=b.session.id;
  const lease=link.lease;
  link.lease=s=>{
    for(let i=0;i<100000;i++) s.seen.add('prior-'+i);
    return lease(s);
  };
  await call('/control/keepalive',key,opened.control_id,{});
  link.lease=lease;
  const before=writes.length;
  const rejected=await call('/control/input',key,opened.control_id,click);
  assert.equal(rejected.code,'QFR_CONTROL_RECONNECT');
  assert.equal((await call('/me',key)).record.quota_used,0);
  assert.equal(writes.length,before);
  const replacement=await call('/control/connect',key,null,{});
  assert.notEqual(replacement.control_id,opened.control_id);
  assert.notEqual(b.session.id,first);
  assert.equal((await call('/control/input',key,replacement.control_id,{...click,opId:'second'})).status,202);
  assert.equal((await call('/me',key)).record.quota_used,1);
});

test('definite local refusal returns its reservation exactly once, unknown delivery stays charged',async t=>{
  const {issue,call,link,core}=await setup(t,{plan:()=>({quotaLimit:2})});
  const {key,key_id}=await issue();
  const {control_id:id}=await call('/control/connect',key,null,{});
  assert.equal((await call('/control/input',key,id,{...click,x:-10})).code,'pointer-outside');
  assert.equal((await call('/me',key)).record.quota_used,0);
  const a=core.reserveControlInput(key_id);
  assert.equal((await call('/control/input',key,id,{...click,opId:'outside',y:99999})).code,'pointer-outside');
  assert.equal((await call('/me',key)).record.quota_used,1);
  a.releaseUnsent();
  a.releaseUnsent();
  assert.equal((await call('/me',key)).record.quota_used,0);
  link.input=async()=>{throw Error('ambiguous');};
  assert.equal((await call('/control/input',key,id,{...click,opId:'lost'})).code,'QFR_INPUT_UNKNOWN');
  assert.equal((await call('/me',key)).record.quota_used,1);
});

test('screenshot command, frame snapshots and video each have an independent live switch',async t=>{
  const {issue,call,exec,device,b,tile}=await setup(t);
  const {key}=await issue();
  const id=(await call('/control/connect',key,null,{})).control_id;
  const screenshot=()=>exec(key,{body:{device_id:device,command:'ui.snapshot'}});
  const set=async items=>assert.equal((await call('/permissions',null,null,{items})).status,200);
  await set({screenshot:false});
  b.session.kvm._feedBinary(tile());
  assert.equal((await screenshot()).status,403);
  assert.equal((await call('/control/frame',key,id)).status,200);
  assert.equal((await call('/control/keepalive',key,id,{})).channel,'video');
  await set({screenshot:true,snapshot:false});
  assert.equal((await screenshot()).status,200);
  assert.equal((await call('/control/frame',key,id)).status,403);
  assert.equal((await call('/control/keepalive',key,id,{})).channel,'video');
  await set({snapshot:true,video:false});
  assert.equal((await call('/control/keepalive',key,id,{})).channel,'snapshot');
  assert.equal((await call('/control/frame',key,id)).status,200);
  assert.equal((await screenshot()).status,200);
  await set({screen:false});
  assert.equal((await screenshot()).status,403);
  assert.equal((await call('/control/frame',key,id)).status,403);
  assert.equal((await call('/control/input',key,id,click)).status,202);
});

test('background tick does not request a full JPEG over a current composite stream but still repairs a missing baseline', async t=>{
    const {issue,call,b,tile}=await setup(t);
    const {key}=await issue();
    const {control_id:id}=await call('/control/connect',key,null,{});
    const stream=await call('/control/stream',key,id,null,true);
    assert.equal(stream.status,200);
    const s=b.session, k=s.kvm, plane=s.framePlane;
    const refreshes=[];
    b._requestSharedRefresh=async (_s,why)=>refreshes.push(why);
    assert.equal(s.fastOpened,true);
    k._feedBinary(tile(80));
    assert.equal(k.snapshot({quietMs:0}).frameFresh,false);
    assert.equal(plane.latest().frame.kind,'composite');
    b._tick();
    assert.equal(s.desktopHealth,'STALE','the single-JPEG endpoint is still stale');
    assert.deepEqual(refreshes,[]);
    b.cfg.strictInputHealth=true;
    b._tick();
    assert.deepEqual(refreshes,['tick-background']);
    b.cfg.strictInputHealth=false;
    plane.requestKeyframe();
    b._tick();
    assert.equal(refreshes.length,2);
    k._feedBinary(tile());
    k._feedBinary(tile(80));
    s.fastStreamEnd('CLIENT_CLOSE');
    await stream.body.cancel();
    b._tick();
    assert.equal(refreshes.length,3);
    assert.equal((await call('/control/close',key,id,{})).status,200);
});

test('conditional snapshots charge for new pictures only, without consuming quota on a missing base or historical response',async t=>{
  const {call,issue,b,tile,link}=await setup(t,{plan:()=>({quotaLimit:3})});
  const {key}=await issue();
  const start=await call('/control/connect',key,null,{channel:'snapshot'});
  const id=start.control_id;
  const get=after=>call('/control/frame?after_seq='+after,key,id);
  assert.equal((await get('bad')).status,400);
  assert.equal((await get('0&after_seq=0')).status,400);
  assert.equal(start.conditional_snapshots,true);
  const first=await get(0);
  assert.equal(first.frame.current,true);
  assert.equal(first.quota_remaining,2);
  const seq=first.frame.seq;
  assert.equal((await get(seq)).unchanged,true);
  assert.equal((await get(seq)).frame,undefined);
  const original=link.frame;
  link.frame=async()=>({status:200,json:{frame:{seq:seq+1,current:false,complete:false}}});
  assert.equal((await get(seq)).unchanged,true);
  link.frame=original;
  b.session.framePlane.requestKeyframe();
  const waiting=await get(seq);
  assert.equal(waiting.unchanged,true);
  assert.equal((await call('/me',key)).record.quota_remaining,2);
  b.session.kvm._feedBinary(tile());
  const next=await get(seq);
  assert.ok(next.frame.seq>seq);
  assert.equal(next.quota_remaining,1);
  await call('/permissions',null,null,{items:{snapshot:false}});
  assert.equal((await get(next.frame.seq)).status,403);
  await call('/control/close',key,id,{});
});

test('a Pro renewal while a fallback snapshot is in flight does not debit the old channel',async t=>{
  const {call,issue,state,link}=await setup(t,{plan:()=>({quotaLimit:1})});
  state.pro={proUntil:1};
  const {key}=await issue();
  const start=await call('/control/connect',key,null,{channel:'auto'});
  assert.equal(start.channel,'snapshot');
  const id=start.control_id;
  const read=link.frame;
  const sent=Promise.withResolvers(), paused=Promise.withResolvers();
  link.frame=async (...args)=>{
    const response=await read(...args);
    sent.resolve();
    await paused.promise;
    return response;
  };
  const late=call('/control/frame?after_seq=0',key,id);
  await sent.promise;
  state.pro={permanent:true};
  try {assert.equal((await call('/control/keepalive',key,id,{})).channel,'video');}
  finally {paused.resolve();}
  const reply=await late;
  assert.equal(reply.unchanged,true);
  assert.equal(reply.mode,'video');
  assert.equal((await call('/me',key)).record.quota_remaining,1);
  assert.equal((await call('/control/frame?after_seq=0',key,id)).unchanged,true);
  assert.equal((await call('/control/frame',key,id)).quota_remaining,0);
});

test('an input that finds a retired bridge session never burns the last unit', async t=>{
  for (const [reason,expected] of [['max-duration','QFR_CONTROL_GONE'],['owner-close','USER_DISCONNECT']]) {
    const {issue,call,b,writes}=await setup(t,{plan:()=>({quotaLimit:1})});
    const {key}=await issue();
    const id=(await call('/control/connect',key,null,{})).control_id;
    await b._closeSession(reason,b.session);
    const before=writes.length;
    const r=await call('/control/input',key,id,click);
    assert.equal(r.code,expected);
    assert.equal((await call('/me',key)).record.quota_used,0);
    assert.equal(r.dispatched,false);
    assert.equal(writes.length,before);
    const next=await call('/control/connect',key,null,{});
    assert.notEqual(next.control_id,id);
    assert.equal((await call('/control/input',key,next.control_id,{...click,opId:'second'})).status,202);
    assert.equal((await call('/me',key)).record.quota_used,1);
  }
});

test('channel choice reaches the bridge: video -> snapshot -> video on the same session',async t=>{
  const {issue,call,b}=await setup(t);
  const {key}=await issue();
  const start=await call('/control/connect',key,null,{channel:'video'});
  assert.equal(start.status,200,JSON.stringify(start));
  assert.equal(start.channel,'video');
  assert.equal(b.session.fastSession.transportMode(),'frames');
  const snap=await call('/control/connect',key,null,{channel:'snapshot'});
  assert.equal(snap.status,200,JSON.stringify(snap));
  assert.equal(snap.reused,true);
  assert.equal(snap.channel,'snapshot');
  // The bridge transport itself left the video lane, not just the local stream.
  assert.equal(b.session.fastSession.transportMode(),'snapshot');
  assert.equal((await call('/control/stream',key,start.control_id)).status,409);
  assert.equal((await call('/control/frame',key,start.control_id)).status,200);
  const back=await call('/control/connect',key,null,{channel:'video'});
  assert.equal(back.channel,'video');
  assert.equal(b.session.fastSession.transportMode(),'frames');
});

test('clipboard write/read forward through the grant whitelist, charge like input, and obey the input switch',async t=>{
  const {call,issue,b,binding}=await setup(t,{automatic:true});
  assert.equal((await call('/devices/'+device+'/rebind',null,null,
    {account_id:'alice',binding_epoch:1,license_pc_hash:binding.deviceId})).status,200);
  const {key}=await issue();
  // mcBase reaches the KVM factory as base (gate3 configurable MC base).
  b.cfg.mcBase='https://localhost:9443';
  const factory=b.kvmFactory;
  let seenBase=null;
  b.kvmFactory=opts=>{ seenBase=opts.base; return factory(opts); };
  const id=(await call('/control/connect',key,null,{})).control_id;
  assert.equal(seenBase,'https://localhost:9443');
  assert.match(b.session.tokenId,/^lea_/); // grant-token path, not the registry
  // POST write (origin spoofing is dropped, only text crosses).
  const written=await call('/control/clipboard',key,id,{text:'hello-clip',origin:'remote',sha256:'deadbeef'});
  assert.equal(written.status,200,JSON.stringify(written));
  assert.equal(written.clipboard.bytes,Buffer.byteLength('hello-clip'));
  assert.equal(written.clipboard.origin,'local');
  assert.ok('quota_remaining' in written);
  // GET read returns the bridge view (meta only, never the body).
  const read=await call('/control/clipboard',key,id);
  assert.equal(read.status,200,JSON.stringify(read));
  assert.equal(read.clipboard.bytes,Buffer.byteLength('hello-clip'));
  assert.equal(read.bodyIncluded,false);
  assert.ok(!JSON.stringify(read).includes('hello-clip'));
  assert.equal((await call('/me',key)).record.quota_used,2); // write+read, 1 each
  // Illegal writes are refused before any charge or forwarding.
  assert.equal((await call('/control/clipboard',key,id,{text:42})).status,400);
  assert.equal((await call('/control/clipboard',key,id,{})).status,400);
  assert.equal((await call('/control/clipboard',key,id,{text:'x'.repeat(262145)})).code,'QFR_CLIPBOARD_TOO_LARGE');
  assert.equal((await call('/me',key)).record.quota_used,2);
  // Exactly at the 262144-byte cap is accepted.
  const max=await call('/control/clipboard',key,id,{text:'y'.repeat(262144)});
  assert.equal(max.status,200,JSON.stringify(max).slice(0,200));
  assert.equal(max.clipboard.bytes,262144);
  assert.equal((await call('/me',key)).record.quota_used,3);
  // Permission follows the input class: keyboard/clipboard switches do
  // not block it, the input switch does (read and write alike).
  const settings=items=>call('/permissions',null,null,{items});
  assert.equal((await settings({keyboard:false,clipboard:false})).status,200);
  assert.equal((await call('/control/clipboard',key,id)).status,200);
  assert.equal((await settings({input:false})).status,200);
  assert.equal((await call('/control/clipboard',key,id)).status,403);
  assert.equal((await call('/control/clipboard',key,id,{text:'no'})).status,403);
  assert.equal((await settings({input:true,keyboard:true,clipboard:true})).status,200);
  assert.equal((await call('/control/clipboard',key,id,{text:'back'})).status,200);
  assert.equal((await call('/control/close',key,id,{})).closed,true);
  assert.equal((await call('/control/clipboard',key,id)).status,409);
});

test('grant whitelist admits clipboard GET|POST only on a session path',async t=>{
  const {grants,binding}=await setup(t,{automatic:true});
  const tokenId='lea_'+'d'.repeat(32);
  const token=tokenId+'.'+'e'.repeat(64);
  grants.publish([{...binding,tokenId,token,keyId:'k1'}]);
  const sess='/session/sess_'+'a'.repeat(16);
  const req=(method,url)=>({method,url,socket:{},headers:{authorization:'Bearer '+token}});
  assert.equal(grants.verify(req('GET',sess+'/clipboard'),token).id,tokenId);
  assert.equal(grants.verify(req('POST',sess+'/clipboard'),token).id,tokenId);
  assert.equal(grants.verify(req('DELETE',sess+'/clipboard'),token),null);
  assert.equal(grants.verify(req('PUT',sess+'/clipboard'),token),null);
  assert.equal(grants.verify(req('GET',sess+'/clipboard/extra'),token),null);
  assert.equal(grants.verify(req('POST','/session/open/clipboard'),token),null);
  assert.equal(grants.verify(req('GET','/clipboard'),token),null);
});
