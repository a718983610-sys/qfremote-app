import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createClient} from '../sdk.js';
import {setup,device} from '../../../server/ext/lea/test/control-fixture.cjs';
import {setTimeout as delay} from 'node:timers/promises';

const identity={deviceId:device,accountId:'alice'};
test('bearer-only connect, command, read-only job polling and automatic session reuse',async t=>{
  const {baseUrl,issue,state,b}=await setup(t);
  const k=await issue();
  const c=createClient({baseUrl,apiKey:k.key,...identity,keyId:k.key_id});
  assert.equal((await c.connect()).json.record.key_id,k.key_id);
  const response=await c.execute('ui.click',{target:{x:1,y:1}});
  assert.equal(response.status,202);
  assert.equal(response.json.confirmed,false);
  assert.equal((await c.waitForJob(response.json.job_id)).json.job.status,'SUCCEEDED');
  assert.deepEqual(state.sent,['ui.click']);
  const [first,second]=await Promise.all([c.openControl(),c.openControl()]);
  assert.equal(first.status,200);
  assert.equal(first.json.control_id,second.json.control_id);
  const sent=await c.input({kind:'key',code:65});
  assert.equal(sent.status,202);
  assert.equal(sent.json.hostReceipt,false);
  assert.equal((await c.keepalive()).json.control_id,first.json.control_id);
  assert.equal((await c.close()).status,200);
  assert.equal(b.session,null);
  await assert.rejects(c.execute('ui.click'),{code:'QFR_CLIENT_CLOSED'});
  assert.equal((await c.connect()).status,200);
  await c.close();
});

test('a replacement must name the same device and supersede the exact previous key',async t=>{
  const {baseUrl,issue,call}=await setup(t);
  const old=await issue();
  const unrelated=await issue();
  const a=createClient({baseUrl,apiKey:old.key,...identity});
  const b=createClient({baseUrl,apiKey:old.key,...identity});
  await a.connect();
  await b.connect();
  await assert.rejects(a.replaceKey(unrelated.key),{code:'QFR_IDENTITY_MISMATCH'});
  await assert.rejects(a.execute('ui.click'),{code:'QFR_CLIENT_CLOSED'});
  const next=await call('/keys',null,null,{replace_key_id:old.key_id});
  const fresh=await b.replaceKey(next.key,{keyId:next.key_id});
  assert.equal(fresh.json.record.key_id,next.key_id);
  assert.equal(fresh.json.record.replaces_key_id,old.key_id);
  assert.equal((await call('/me',old.key)).status,401);
  assert.equal((await b.execute('sys.ping',{}, {async:false})).status,200);
  await b.close();
});

test('frame iterator resumes after transport loss and an explicit close stops reconnects', {timeout:8000},async t=>{
  const {baseUrl,issue,b,tile}=await setup(t);
  const k=await issue();
  const c=createClient({baseUrl,apiKey:k.key});
  await c.openControl();
  const frames=c.frames();
  const first=await frames.next();
  assert.equal(first.value.complete,true);
  const stream=b.session.fastStreamEnd;
  stream('WRITE_FAILED');
  const next=frames.next();
  for (let i=0;i<60 && !b.session.fastStreamEnd;i++) await delay(20);
  b.session.kvm._feedBinary(tile());
  assert.equal((await next).value.current,true);
  assert.notEqual(b.session.fastStreamEnd,stream);
  await c.close();
  assert.equal((await frames.next()).done,true);
  assert.equal(b.session,null);
});

test('numbered host input can be sent without blocking on ACK and checked afterward',async t=>{
  const {baseUrl,issue,b}=await setup(t,{numbered:true});
  const k=await issue();
  const c=createClient({baseUrl,apiKey:k.key});
  const connected=await c.openControl();
  assert.equal(connected.json.numbered_input,true);
  let sent;
  b.session.kvm.relay.sendText=async line=>{sent=JSON.parse(line);return {status:'SENT_ACCEPTED'};};
  const r=await c.input({kind:'key',code:65});
  assert.equal(r.json.pending,true);
  assert.equal((await c.receipt(r.opId)).status,202);
  const unsigned={opId:sent.opId,qfHostReceipt:true,host:true,status:'executed',accepted:true};
  assert.equal(b.noteHostReceipt(unsigned).ok,false,'an unsigned host flag is not execution evidence');
  const {installSimulatedReceiptVerifier}=await import('../../../server/assistbridge/tests/simulated-receipt-verifier.cjs');
  const sign=installSimulatedReceiptVerifier(b);
  assert.ok(b.noteHostReceipt(sign(unsigned)).ok);
  assert.equal((await c.receipt(r.opId)).json.hostReceipt,true);
  await c.close();
});

test('never send an action to a misidentified device, redirect or insecure origin',async()=>{
  assert.throws(()=>createClient({baseUrl:'http://example.com',apiKey:'fixture'}),{code:'QFR_BAD_ORIGIN'});
  const calls=[];
  const c=createClient({baseUrl:'https://example.test',apiKey:'fixture',...identity,
    fetchImpl:async (url,options)=>{
      calls.push(url);
      assert.equal(options.redirect,'error');
      return {status:200,json:async()=>({record:{key_id:'k_1',device_scope:'other',account_id:'alice',status:'active'}})};
    }});
  await assert.rejects(c.execute('ui.input'),{code:'QFR_IDENTITY_MISMATCH'});
  assert.deepEqual(calls,['https://example.test/api/lea/v1/me']);
});

test('an ambiguous command is never submitted twice, all nonces are fresh and errors contain no secret',async()=>{
  const calls=[];
  const c=createClient({baseUrl:'https://example.test',apiKey:'private-value',...identity,
    fetchImpl:async (url,options)=>{
      calls.push(options.headers);
      if(url.endsWith('/execute')) throw Error('lost');
      return {status:200,json:async()=>({record:{key_id:'k_1',device_scope:device,account_id:'alice',status:'active'}})};
    }});
  await assert.rejects(c.execute('ui.input'),e=>e.code==='QFR_OUTCOME_UNKNOWN' && !!e.idempotencyKey && !JSON.stringify(e).includes('private-value'));
  assert.equal(calls.length,2);
  assert.notEqual(calls[0]['X-QFR-Nonce'],calls[1]['X-QFR-Nonce']);
});

test('a half-open frame response reconnects without replaying input, a quiet healthy desktop sends only heartbeats', {timeout:6000},async t=>{
  const {baseUrl,issue,b}=await setup(t);
  const k=await issue();
  let attempts=0;
  b.cfg.fastHeartbeatMs=500;
  const c=createClient({baseUrl,apiKey:k.key,streamTimeoutMs:1050,
    fetchImpl:async (url,options)=>{
      if (url.endsWith('/control/stream') && ++attempts===1) {
        return new Response(new ReadableStream({start(ctrl){
          options.signal.addEventListener('abort',()=>ctrl.error(new Error('half open')),{once:true});
        }}));
      }
      return fetch(url,options);
    }});
  t.after(()=>c.close());
  await c.openControl();
  const stream=c.frames();
  assert.equal((await stream.next()).value.current,true);
  assert.equal(attempts,2);
  await assert.rejects(c.frames().next(),{code:'QFR_STREAM_ACTIVE'});
  const before=b.session.fastStreamEnd;
  const next=stream.next();
  await delay(1450);
  assert.equal(b.session.fastStreamEnd,before);
  assert.equal(attempts,2);
  await c.close();
  assert.equal((await next).done,true);
});

test('an owner stop while using snapshots or another app closing the API session halts retries',async t=>{
  const {baseUrl,issue,b,call}=await setup(t);
  const k=await issue();
  const states=[];
  const client=createClient({baseUrl,apiKey:k.key,onState:s=>states.push(s.state)});
  await client.openControl({channel:'snapshot'});
  await b._closeSession('owner-close');
  assert.equal((await client.keepalive()).json.code,'USER_DISCONNECT');
  assert.equal(states.at(-1),'stopped');
  assert.equal(b.session,null);
  await client.connect();
  const next=await client.openControl();
  assert.equal((await call('/control/close',k.key,next.json.control_id,{})).status,200);
  assert.equal((await client.keepalive()).json.code,'USER_DISCONNECT');
  assert.equal(states.at(-1),'stopped');
  assert.equal(b.session,null);
});

test('an expired lease is not a user stop, even if the renew request arrives before the bridge clock tick', {timeout:6000},async t=>{
  const {baseUrl,issue,b}=await setup(t);
  const k=await issue();
  const client=createClient({baseUrl,apiKey:k.key});
  await client.openControl();
  const before=b.session;
  const stream=client.frames();
  assert.ok((await stream.next()).value.complete);
  b.cfg.maxSessionMs=1;
  const ended=await client.keepalive();
  assert.equal(ended.json.code,'QFR_CONTROL_GONE');
  b.cfg.maxSessionMs=1800000;
  assert.ok((await stream.next()).value.complete);
  assert.notEqual(b.session.id,before.id);
  assert.equal(b.session.nodeId,before.nodeId);
  await client.close();
  await stream.return();
});

test('cancelled opens release their bridge slot even before an API id exists', {timeout:6000},async t=>{
  const {baseUrl,issue,b,link}=await setup(t);
  const k=await issue();
  const c=createClient({baseUrl,apiKey:k.key});
  let release,opened;
  const wait=new Promise(resolve=>{opened=resolve;});
  const hold=new Promise(resolve=>{release=resolve;});
  const original=link.open;
  link.open=async binding=>{
    const r=await original(binding);
    opened();
    await hold;
    return r;
  };
  const cancelled=assert.rejects(c.openControl(),{code:'QFR_CLIENT_CLOSED'});
  await wait;
  await c.close();
  await cancelled;
  await delay(40);
  release();
  for (let i=0;i<80 && b.session;i++) await delay(15);
  assert.equal(b.session,null);
});

test('a wrong replacement secret can be corrected without losing the previously verified predecessor',async t=>{
  const {baseUrl,issue,call}=await setup(t);
  const old=await issue();
  const unrelated=await issue();
  const client=createClient({baseUrl,apiKey:old.key});
  await client.connect();
  const next=await call('/keys',null,null,{replace_key_id:old.key_id});
  await assert.rejects(client.replaceKey(unrelated.key,{keyId:unrelated.key_id}),{code:'QFR_IDENTITY_MISMATCH'});
  assert.equal((await client.replaceKey(next.key,{keyId:next.key_id})).json.record.key_id,next.key_id);
  await client.close();
});

test('open retries transient identity lookups on the original key and stops on explicit close',{timeout:9000},async t=>{
  const {baseUrl,issue,b}=await setup(t);
  const k=await issue();
  let lookups=0,opens=0,connected=false;
  const client=createClient({baseUrl,apiKey:k.key,...identity,
    onState:event=>{if(event.state==='connected') connected=true;},
    fetchImpl:(url,options)=>{
    if(url.endsWith('/me') && ++lookups===1) throw Error('temporary transport failure');
    if(url.endsWith('/control/connect')) opens++;
    return fetch(url,options);
  }});
  t.after(()=>client.close());
  await assert.rejects(client.openControl(),{code:'QFR_NETWORK'});
  for(let i=0;i<60 && !connected;i++) await delay(50);
  assert.equal(connected,true);
  assert.equal(lookups,2);
  assert.equal(opens,1);
  assert.equal(b.session?.nodeId,'node//'+device);
  await client.close();
  assert.equal(b.session,null);
});

test('the SDK will not accept a successful connect with the wrong identity or incomplete data',async()=>{
  for(const data of [{},{control_id:'different',device_id:'other',channel:'video',key_id:'k1'}]) {
    const calls=[];
    const client=createClient({baseUrl:'https://mock.invalid',apiKey:'fixture',...identity,fetchImpl:async url=>{
      calls.push(url);
      return {status:200,json:async()=>url.endsWith('/me')?
        {record:{account_id:'alice',device_scope:device,key_id:'k1',status:'active'}}:data};
    }});
    await assert.rejects(client.openControl(),{code:'QFR_CONTROL_IDENTITY_MISMATCH'});
    await assert.rejects(client.input({kind:'key',code:65}));
    assert.equal(calls.length,2);
  }
});

test('after an ambiguous input the SDK probes the lease promptly without replaying the action', {timeout:6500},async t=>{
  const {baseUrl,issue,b}=await setup(t);
  const k=await issue();
  let writes=0,leases=0;
  const client=createClient({baseUrl,apiKey:k.key,...identity,fetchImpl:async(url,opts)=>{
    if(url.endsWith('/control/keepalive'))leases++;
    const response=await fetch(url,opts);
    if(url.endsWith('/control/input')){
      writes++;
      await response.text();
      throw Error('response lost after write');
    }
    return response;
  }});
  t.after(()=>client.close());
  await client.openControl({channel:'snapshot'});
  const original=b.session.id;
  await assert.rejects(client.input({kind:'key',code:65}),{code:'QFR_OUTCOME_UNKNOWN'});
  for(let i=0;i<40 && !leases;i++) await delay(40);
  assert.equal(leases,1);
  assert.equal(writes,1);
  assert.equal(original,b.session.id);
  assert.equal((await client.close()).status,200);
  assert.equal(b.session,null);
});

test('explicit key replacement resumes the last requested device after exhaustion, but never after manual close', {timeout:7500},async t=>{
  let order=0;
  const {baseUrl,issue,b,call}=await setup(t,{plan:()=>({planId:'order-'+(++order),quotaLimit:1})});
  const first=await issue();
  const states=[];
  const client=createClient({baseUrl,apiKey:first.key,...identity,onState:e=>states.push(e.state)});
  t.after(()=>client.close());
  await client.openControl({channel:'snapshot'});
  assert.equal((await client.input({kind:'key',code:65})).json.quota_remaining,0);
  assert.equal(states.at(-1),'key-required');
  await assert.rejects(client.execute('sys.ping'),{code:'QFR_QUOTA_EXHAUSTED'});
  const second=await call('/keys',null,null,{replace_key_id:first.key_id});
  const next=await client.replaceKey(second.key,{keyId:second.key_id});
  assert.equal(next.control?.json?.key_id,second.key_id);
  assert.equal(next.control.json.channel,'snapshot');
  assert.equal(b.session?.nodeId,'node//'+device);
  await client.close();
  const third=await call('/keys',null,null,{replace_key_id:second.key_id});
  const verified=await client.replaceKey(third.key,{keyId:third.key_id});
  assert.equal(verified.json.record.key_id,third.key_id);
  assert.equal(verified.control,undefined);
  assert.equal(b.session,null);
});

test('JPEG references are response-local, immutable to consumers and discarded after an invalid baseline', {timeout:6000},async t=>{
  const {baseUrl,issue}=await setup(t);
  const {key}=await issue();
  let streams=0;
  const frame=(seq,rects,baseSeq)=>JSON.stringify({type:'frame',baseSeq,
    frame:{seq,width:100,height:100,complete:true,current:true,rects}})+'\n';
  const c=createClient({baseUrl,apiKey:key,fetchImpl:async(url,opts)=>{
    if(!url.endsWith('/control/stream'))return fetch(url,opts);
    streams++;
    if(streams===1){
      assert.equal(opts.headers['X-QFR-Frame-Format'],'rect-refs-v1');
      return new Response(frame(1,[{jpegBase64:'YmFzZQ=='}])+frame(3,[0,{jpegBase64:'cmVnaW9u'}],1)+
        frame(4,[0],2),{headers:{'X-QFR-Frame-Format':'rect-refs-v1'}});
    }
    assert.equal(opts.headers['X-QFR-Frame-Format'],undefined);
    return new Response(frame(7,[{jpegBase64:'bmV3'}]));
  }});
  await c.openControl();
  const frames=c.frames();
  try {
    const first=(await frames.next()).value;
    first.rects[0].jpegBase64='mutated';
    const next=(await frames.next()).value;
    assert.deepEqual(next.rects.map(r=>r.jpegBase64),['YmFzZQ==','cmVnaW9u']);
    assert.equal((await frames.next()).value.seq,7);
    assert.equal(streams,2);
  } finally {await frames.return();await c.close();}
});

test('explicit close cancels a connect accepted by the server before the client received its ID',{timeout:7000},async t=>{
  const {baseUrl,issue,b}=await setup(t);
  const {key}=await issue();
  let release,posted;
  const held=new Promise(resolve=>{release=resolve;});
  const pending=new Promise(resolve=>{posted=resolve;});
  const c=createClient({baseUrl,apiKey:key,fetchImpl:async (url,opts)=>{
    const reply=await fetch(url,opts);
    if(url.endsWith('/control/connect')) {
      // The entire response has been sent. Closing TCP alone cannot tell
      // the server that the user stopped before the SDK learned this ID.
      const payload=await reply.text();
      posted();
      await held;
      return new Response(payload,{status:reply.status});
    }
    return reply;
  }});
  const open=c.openControl();
  await pending;
  assert.ok(b.session);
  let result;
  try {result=await c.close();} finally {release();}
  await assert.rejects(open,{code:'QFR_CLIENT_CLOSED'});
  assert.equal(result.status,200);
  assert.equal(b.session===null,true,'the host must be released even when the reply was lost');
});

test('opening cancellations are key-bound, fence delayed opens and cannot evict a reused session',async t=>{
  const {issue,call,b}=await setup(t);
  const {key}=await issue(), other=(await issue()).key;
  const a=crypto.randomUUID(), next=crypto.randomUUID();
  const cancel=(k,id)=>call('/control/close',k,'opening:'+id,{});
  const connect=id=>call('/control/connect',key,null,{opening_id:id});
  assert.equal((await cancel(other,a)).status,200);
  const response=await connect(a);
  assert.equal(response.status,200);
  assert.equal((await cancel(other,a)).status,200);
  assert.ok(b.session);
  assert.equal((await connect(next)).control_id,response.control_id);
  assert.equal((await cancel(key,a)).status,200);
  assert.equal((await cancel(key,next)).status,200);
  assert.equal((await call('/control/keepalive',key,response.control_id,{})).status,200);
  assert.equal((await call('/control/close',key,response.control_id,{})).status,200);
  const late=crypto.randomUUID();
  assert.equal((await cancel(key,late)).status,200);
  assert.equal((await connect(late)).code,'USER_DISCONNECT');
  assert.equal((await connect('not-a-uuid')).status,400);
  assert.equal(b.session,null);
});

test('opt-in snapshots follow Pro downgrade and renewal, suppress unchanged frames and stop at the last unit',{timeout:8500},async t=>{
  const {baseUrl,issue,call,b,tile,state,routes}=await setup(t,{plan:()=>({quotaLimit:2})});
  const {key}=await issue();
  const client=createClient({baseUrl,apiKey:key,...identity});
  t.after(()=>client.close());
  assert.equal((await client.openControl()).json.channel,'video');
  const stream=client.frames({snapshotIntervalMs:40});
  const first=(await stream.next()).value;
  assert.ok(first.current && first.complete);
  state.pro={proUntil:1};
  routes.controls.review();
  assert.equal((await client.keepalive()).json.channel,'snapshot');
  const snap=await stream.next();
  assert.equal(snap.done,false);
  assert.equal(snap.value.current,true);
  assert.equal((await call('/me',key)).record.quota_remaining,1);
  const pending=stream.next();
  await delay(180);
  assert.equal((await call('/me',key)).record.quota_remaining,1);
  state.pro={permanent:true};
  assert.equal((await client.keepalive()).json.channel,'video');
  b.session.kvm._feedBinary(tile());
  const renewed=await pending;
  assert.equal(renewed.value.current,true);
  assert.equal((await call('/me',key)).record.quota_remaining,1);
  state.pro={proUntil:1};
  assert.equal((await client.keepalive()).json.channel,'snapshot');
  const {solidJpeg}=await import('../../../server/assistbridge/tests/helpers.cjs');
  const changedJpeg=solidJpeg(100,100,[90,100,110]),changed=Buffer.alloc(8+changedJpeg.length);
  changed.writeUInt16BE(3);changed.writeUInt16BE(changed.length,2);changedJpeg.copy(changed,8);
  b.session.kvm._feedBinary(changed);
  assert.equal((await stream.next()).value.complete,true);
  assert.equal((await stream.next()).done,true);
  assert.equal((await call('/me',key)).record.quota_remaining,0);
  await assert.rejects(client.input({kind:'key',code:66}),{code:'QFR_QUOTA_EXHAUSTED'});
  await client.close();
});

test('paid polling needs explicit opt-in, honors cancellation and never retries a lost snapshot',{timeout:7500},async t=>{
  const {baseUrl,issue}=await setup(t);
  const {key}=await issue();
  let shots=0,drop=false;
  const c=createClient({baseUrl,apiKey:key,fetchImpl:async(url,opts)=>{
    if(url.includes('/control/frame')) {
      shots++;
      if(drop)throw Error('lost response');
    }
    return fetch(url,opts);
  }});
  t.after(()=>c.close());
  await c.openControl({channel:'snapshot'});
  assert.equal((await c.frames().next()).done,true);
  assert.equal(shots,0);
  await assert.rejects(c.frames({snapshotIntervalMs:-1}).next(),{code:'QFR_BAD_SNAPSHOT_INTERVAL'});
  const abort=new AbortController();
  const it=c.frames({snapshotIntervalMs:60000,signal:abort.signal});
  assert.equal((await it.next()).value.current,true);
  const pending=it.next();
  abort.abort();
  assert.equal((await pending).done,true);
  assert.equal(shots,1);
  drop=true;
  await assert.rejects(c.frames({snapshotIntervalMs:25}).next(),{code:'QFR_SNAPSHOT_UNKNOWN'});
  await delay(140);
  assert.equal(shots,2);
  await c.close();
});

test('a long snapshot interval wakes immediately for video and legacy endpoints are not polled for a fee',{timeout:6500},async t=>{
  const {baseUrl,issue,state,b,tile}=await setup(t);
  state.pro={proUntil:1};
  const {key}=await issue();
  let shots=0,legacy=true;
  const c=createClient({baseUrl,apiKey:key,fetchImpl:async(url,opts)=>{
    const res=await fetch(url,opts);
    if(legacy && url.endsWith('/control/connect')){
      const data=await res.json();
      delete data.conditional_snapshots;
      return Response.json(data);
    }
    if(url.includes('/control/frame'))shots++;
    return res;
  }});
  try {
    await c.openControl();
    await assert.rejects(c.frames({snapshotIntervalMs:10}).next(),{code:'QFR_CONDITIONAL_UNAVAILABLE'});
    assert.equal(shots,0);
    legacy=false;
    await c.keepalive();
    const frames=c.frames({snapshotIntervalMs:60000});
    assert.equal((await frames.next()).value.current,true);
    const pending=frames.next();
    await delay(55);
    state.pro={permanent:true};
    assert.equal((await c.keepalive()).json.channel,'video');
    b.session.kvm._feedBinary(tile());
    assert.equal((await pending).value.complete,true);
    assert.equal(shots,1);
    await frames.return();
  } finally {await c.close();}
});

test('input during natural rollover waits for the new ID on the original device and is sent once',{timeout:6500},async t=>{
  const {baseUrl,issue,b,call}=await setup(t);
  const {key}=await issue();
  const ids=[];
  const arrived=Promise.withResolvers(),release=Promise.withResolvers();
  let opens=0;
  const c=createClient({baseUrl,apiKey:key,...identity,fetchImpl:async(url,opts)=>{
    if(url.endsWith('/control/input')) ids.push(opts.headers['X-QFR-Control-Id']);
    const r=await fetch(url,opts);
    if(url.endsWith('/control/connect') && ++opens===2){
      arrived.resolve();
      await release.promise;
    }
    return r;
  }});
  try {
    const initial=(await c.openControl()).json;
    b.cfg.maxSessionMs=1;
    await delay(5);
    assert.equal((await c.keepalive()).json.code,'QFR_CONTROL_GONE');
    b.cfg.maxSessionMs=1800000;
    await arrived.promise;
    assert.equal(b.session.nodeId,'node//'+device);
    const input=c.input({kind:'key',code:65});
    release.resolve();
    assert.equal((await input).status,202);
    assert.equal(opens,2);
    assert.equal(ids.length,1);
    assert.notEqual(ids[0],initial.control_id);
    assert.equal((await call('/me',key)).record.quota_used,1);
  } finally {release.resolve();await c.close();}
});

test('cancel or a slow reconnect never sends a stale waiting input after the close or deadline',{timeout:7000},async t=>{
  for(const manual of [false,true]) {
    const {baseUrl,issue,b}=await setup(t);
    const {key}=await issue();
    let opens=0,inputs=0;
    const arrived=Promise.withResolvers(),release=Promise.withResolvers();
    const c=createClient({baseUrl,apiKey:key,resumeWaitMs:manual?2000:60,fetchImpl:async(url,opts)=>{
      if(url.endsWith('/control/input')) inputs++;
      const r=await fetch(url,opts);
      if(url.endsWith('/control/connect') && ++opens===2){
        arrived.resolve();
        await release.promise;
      }
      return r;
    }});
    try {
      await c.openControl();
      b.cfg.maxSessionMs=1;
      await delay(5);
      assert.equal((await c.keepalive()).json.code,'QFR_CONTROL_GONE');
      b.cfg.maxSessionMs=1800000;
      const connecting=c.openControl().catch(e=>e);
      await arrived.promise;
      const checked=assert.rejects(c.input({kind:'click',x:5,y:6}),e=>
        manual ? e.code==='QFR_CLIENT_CLOSED' : e.code==='QFR_RESUME_PENDING' && e.dispatched===false);
      if(manual)await c.close();
      else await checked;
      release.resolve();
      await connecting;
      await checked;
      assert.equal(inputs,0);
    } finally {release.resolve();await c.close();}
  }
});

test('a delayed frame or terminal line from a retired stream cannot replace or stop its successor',{timeout:6000},async t=>{
  const {baseUrl,issue,b}=await setup(t);
  const {key}=await issue();
  let streams=0;
  const frame=seq=>JSON.stringify({type:'frame',frame:{seq,width:10,height:10,complete:true,current:true,rects:[]}})+'\n';
  const c=createClient({baseUrl,apiKey:key,fetchImpl:async(url,opts)=>{
    if(!url.endsWith('/control/stream'))return fetch(url,opts);
    if(++streams===1)return new Response(frame(1)+frame(2)+'{"type":"end","code":"USER_DISCONNECT"}\n');
    return new Response(frame(3));
  }});
  const initial=await c.openControl();
  const it=c.frames();
  try {
    assert.equal((await it.next()).value.seq,1);
    await b._closeSession('max-duration',b.session);
    assert.equal((await c.keepalive()).json.code,'QFR_CONTROL_GONE');
    const next=await c.openControl();
    assert.notEqual(next.json.control_id,initial.json.control_id);
    assert.equal((await it.next()).value.seq,3);
    assert.equal((await c.keepalive()).json.control_id,next.json.control_id);
  } finally {await it.return();await c.close();}
});

test('the SDK validates the wait bound and never opens a control implicitly before first use',async t=>{
  const {baseUrl,issue,b}=await setup(t);
  const {key}=await issue();
  for(const v of [-1,1.5,2**31,NaN])assert.throws(()=>createClient({baseUrl,apiKey:key,resumeWaitMs:v}),{code:'QFR_BAD_RESUME_WAIT'});
  const c=createClient({baseUrl,apiKey:key,resumeWaitMs:0});
  await c.connect();
  await assert.rejects(c.input({kind:'key',code:65}),{code:'QFR_NO_CONTROL'});
  assert.equal(b.session,null);
  await c.openControl();
  await b._closeSession('max-duration',b.session);
  assert.equal((await c.keepalive()).json.code,'QFR_CONTROL_GONE');
  await assert.rejects(c.frame(),{code:'QFR_NO_CONTROL'});
  await c.close();
});

test('the first input to discover a natural expiry reaches the original device once and consumes one unit',{timeout:6500},async t=>{
  const {baseUrl,issue,b,call,writes}=await setup(t,{plan:()=>({quotaLimit:2})});
  const {key}=await issue();
  const attempts=[];
  const c=createClient({baseUrl,apiKey:key,...identity,fetchImpl:async(url,opts)=>{
    const r=await fetch(url,opts);
    if (url.endsWith('/control/input')) attempts.push([opts.headers['X-QFR-Control-Id'],JSON.parse(opts.body).opId,r.status]);
    return r;
  }});
  try {
    const initial=(await c.openControl()).json;
    const old=b.session;
    await b._closeSession('max-duration',old);
    const before=writes.length;
    const input=await c.input({kind:'move',x:18,y:27});
    assert.equal(input.status,202);
    assert.equal(b.session.nodeId,old.nodeId);
    assert.notEqual(b.session.id,old.id);
    assert.equal(attempts.length,2);
    assert.deepEqual(attempts[0],[initial.control_id,input.opId,409]);
    assert.notEqual(attempts[1][0],initial.control_id);
    assert.deepEqual(attempts[1].slice(1),[input.opId,202]);
    assert.equal(writes.length,before+1);
    assert.equal((await call('/me',key)).record.quota_used,1);
  } finally {await c.close();}
});

test('a manual stop, a missing non-dispatch proof, and opting out all prevent a second submission',{timeout:8500},async t=>{
  for(const condition of ['manual','unproved','opt-out','unknown']){
    const {baseUrl,issue,b}=await setup(t);
    const {key}=await issue();
    let attempts=0;
    const c=createClient({baseUrl,apiKey:key,...identity,resumeWaitMs:condition==='opt-out'?0:1500,
      fetchImpl:async(url,opts)=>{
        if (url.endsWith('/control/input')) {
          attempts++;
          if(condition==='unproved')return Response.json({code:'QFR_CONTROL_GONE'},{status:409});
          if(condition==='unknown')return Response.json({code:'QFR_INPUT_UNKNOWN',dispatched:false},{status:502});
        }
        return fetch(url,opts);
      }});
    try {
      await c.openControl();
      await b._closeSession(condition==='manual'?'owner-close':'max-duration',b.session);
      const input=await c.input({kind:'key',code:65});
      assert.equal(input.json.code,condition==='manual'?'USER_DISCONNECT':condition==='unknown'?'QFR_INPUT_UNKNOWN':'QFR_CONTROL_GONE');
      assert.equal(attempts,1);
      assert.equal(b.session,null);
    } finally {await c.close();}
  }
});

test('input hitting the bridge duration limit before its cleanup tick is delivered once', {timeout:6000},async t=>{
  const {baseUrl,issue,b,writes,call}=await setup(t);
  const {key}=await issue();
  const c=createClient({baseUrl,apiKey:key,...identity});
  try {
    await c.openControl();
    const old=b.session;
    const before=writes.length;
    old.openedAtMono-=b.cfg.maxSessionMs+1;
    const sent=await c.input({kind:'move',x:16,y:22});
    assert.equal(sent.status,202,JSON.stringify(sent.json));
    assert.equal(writes.length,before+1);
    assert.notEqual(b.session.id,old.id);
    assert.equal(b.session.nodeId,old.nodeId);
    assert.equal((await call('/me',key)).record.quota_used,1);
  } finally {await c.close();}
});

test('a connected stream can resubscribe and replace an expired control without an artificial delay', {timeout:6000}, async t=>{
  const {baseUrl,issue,b}=await setup(t);
  const {key}=await issue();
  const waits=[];
  const frame=seq=>JSON.stringify({type:'frame',frame:{seq,width:10,height:10,complete:true,current:true,rects:[]}})+'\n';
  let streams=0;
  const c=createClient({baseUrl,apiKey:key,
    onState:ev=>{if(ev.state==='reconnecting' && ev.retryInMs!=null)waits.push(ev.retryInMs);},
    fetchImpl:async(url,opts)=>{
      if(!url.endsWith('/control/stream'))return fetch(url,opts);
      if (++streams===1) return new Response(frame(1)+'{"type":"end","code":"WRITE_FAILED"}\n');
      if (streams===2) return fetch(url,opts);
      if (streams===3) return Response.json({code:'ENTITLEMENT_UNAVAILABLE'},{status:503});
      return new Response(frame(2)+'{"type":"end","code":"USER_DISCONNECT"}\n');
    }});
  await c.openControl();
  const firstSession=b.session.id;
  const it=c.frames();
  try {
    assert.equal((await it.next()).value.seq,1);
    await b._closeSession('max-duration',b.session);
    assert.equal((await it.next()).value.seq,2);
    assert.notEqual(b.session.id,firstSession);
    assert.equal((await it.next()).done,true);
    assert.deepEqual(waits,[0,0,250]);
    assert.equal(streams,4);
  } finally {await it.return();await c.close();}
});

test('repeated short streams back off after the first immediate resubscription',async t=>{
  const {baseUrl,issue}=await setup(t);
  const {key}=await issue();
  const waits=[];
  let streams=0;
  const c=createClient({baseUrl,apiKey:key,
    onState:ev=>{if(ev.state==='reconnecting')waits.push(ev.retryInMs);},
    fetchImpl:async(url,opts)=>{
      if(!url.endsWith('/control/stream'))return fetch(url,opts);
      const frame={seq:++streams,width:10,height:10,current:true,complete:true,rects:[]};
      return new Response(JSON.stringify({type:'frame',frame})+'\n');
    }});
  await c.openControl();
  const it=c.frames();
  try {
    for(let i=1;i<=3;i++)assert.equal((await it.next()).value.seq,i);
    assert.deepEqual(waits,[0,150]);
  } finally {await it.return();await c.close();}
});
