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
  assert.ok(b.noteHostReceipt({opId:sent.opId,qfHostReceipt:true,host:true,status:'executed',accepted:true}).ok);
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
  const pending=c.openControl();
  await wait;
  await c.close();
  await assert.rejects(pending,{code:'QFR_CLIENT_CLOSED'});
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
