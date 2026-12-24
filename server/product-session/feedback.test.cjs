'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {Readable}=require('node:stream');
const {createFeedback,configuredRelay,validate,PATH}=require('./feedback.cjs');
const origin='https://feedback-fixture.invalid';
const fixed={id:'986f6bf8-7392-4dda-82f7-70f8e89c5274',type:'connection',title:'连接体验',description:'这是一条离线反馈夹具',contact:'',honey:'',attachment:null};
async function request(handler, body=fixed, opts={}) {
  const bytes=Buffer.from(JSON.stringify(body));
  const req=Readable.from([bytes]);req.url=PATH;req.method=opts.method||'POST';req.headersDistinct={
    origin:[opts.origin||origin],host:['feedback-fixture.invalid'],'sec-fetch-site':['same-origin'],
    'content-type':['application/json'],'content-length':[String(bytes.length)]};
  if(opts.forwarded)req.headersDistinct['x-forwarded-proto']=['https'];
  req.socket={encrypted:opts.encrypted!==false,remoteAddress:'127.0.0.1'};
  let status,headers,data;const res={writeHead(s,h){status=s;headers=h;},end(v){data=JSON.parse(v);}};
  await handler(req,res);return {status,headers,data};
}
test('confirmed relay acceptance gets one receipt, identical retry does not deliver twice',async()=>{
  let n=0;const client=createFeedback({origin,deliver:async()=>{n++;return true;}});
  for(let i=0;i<2;i++){const r=await request(client);a.equal(r.status,202);a.equal(r.data.id,fixed.id);}
  a.equal(n,1);
});
test('unconfirmed relay remains retryable with the same request identifier',async()=>{
  let n=0;const client=createFeedback({origin,deliver:async()=>++n>1});
  a.equal((await request(client)).status,503);a.equal((await request(client)).status,202);
});
test('untrusted browser origin, no trusted peer, and read method do not deliver',async()=>{
  const client=createFeedback({origin,deliver:async()=>{throw Error('must not call relay');}});
  a.equal((await request(client,fixed,{origin:'https://other-fixture.invalid'})).status,403);
  a.equal((await request(client,fixed,{encrypted:false,forwarded:true})).status,403);
  a.equal((await request(client,fixed,{method:'GET'})).status,405);
});
test('form schema rejects unrecognized fields and unusable attachment',()=>{
  a.equal(validate({...fixed,extra:'not part of the contract'}),null);
  a.equal(validate({...fixed,attachment:'aGVsbG8='}),null);
  a.equal(validate({...fixed,honey:'not empty'}),null);
  a.ok(validate(fixed));
});
test('limits attempts and emits a retry time without reporting success',async()=>{
  const client=createFeedback({origin,deliver:async()=>true});
  for(let i=0;i<12;i++)a.equal((await request(client)).status,202);
  const r=await request(client);a.equal(r.status,429);a.equal(r.data.ok,false);a.equal(r.headers['Retry-After'],'600');
});
test('attachment needs a trusted inspection acknowledgement before relay',async()=>{
  const img=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(16)]).toString('base64');
  let sent=0;
  const handler=createFeedback({origin,deliver:async()=>{sent++;return true;}});
  const r=await request(handler,{...fixed,attachment:img});
  a.equal(r.status,422);a.equal(sent,0);
});
test('parallel retries wait for single attachment inspection and delivery',async()=>{
  let release,notify;
  const started=new Promise(resolve=>{notify=resolve;});
  let sent=0;
  const handler=createFeedback({origin,inspectAttachment:()=>new Promise(resolve=>{release=resolve;notify();}),deliver:async()=>{sent++;return true;}});
  const img=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(16)]).toString('base64');
  const body={...fixed,attachment:img};
  const first=request(handler,body);await started;
  a.equal((await request(handler,body)).status,409);
  release(img);a.equal((await first).status,202);
  a.equal((await request(handler,body)).status,202);a.equal(sent,1);
});
test('relay uses the trusted processor output, not the uploaded bytes',async()=>{
  const sample=marker=>Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(16,marker)]).toString('base64');
  const uploaded=sample(7),canonical=sample(0);let relayed=null;
  const handler=createFeedback({origin,inspectAttachment:async()=>canonical,deliver:async content=>{relayed=content.attachment;return true;}});
  a.equal((await request(handler,{...fixed,attachment:uploaded})).status,202);
  a.equal(relayed.base64,canonical);a.notEqual(relayed.base64,uploaded);
});
test('a boolean inspector result is not an approved replacement image',async()=>{
  const uploaded=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(16)]).toString('base64');
  let delivery=0;
  const handler=createFeedback({origin,inspectAttachment:async()=>true,deliver:async()=>{delivery++;return true;}});
  a.equal((await request(handler,{...fixed,attachment:uploaded})).status,422);
  a.equal(delivery,0);
});

test('trusted composition reads a restricted credential but does not open networking', async t=>{
  const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
  const {loadFeedbackCredential}=require('./feedback.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-feedback-config-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'feedback.json');
  const value={origin,relayUrl:'https://relay-fixture.invalid/receive',apiKey:'local-unit-fixture',recipient:'review@example.invalid'};
  fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
  const feedback=loadFeedbackCredential(file);
  a.equal(feedback.origin,origin);a.equal(typeof feedback.deliver,'function');
  a.equal(JSON.stringify(feedback).includes('@'),false);
  fs.chmodSync(file,0o644);
  a.throws(()=>loadFeedbackCredential(file),{message:'FEEDBACK_CREDENTIAL_REFUSED'});
  const sym=path.join(root,'link');fs.symlinkSync(file,sym);
  a.throws(()=>loadFeedbackCredential(sym),{message:'FEEDBACK_CREDENTIAL_REFUSED'});
  a.throws(()=>loadFeedbackCredential(path.join(root,'absent')),{message:'FEEDBACK_CREDENTIAL_REFUSED'});
  fs.chmodSync(file,0o600);fs.writeFileSync(file,JSON.stringify({...value,unexpected:true}));
  a.throws(()=>loadFeedbackCredential(file),{message:'FEEDBACK_CREDENTIAL_REFUSED'});
});

test('matched inbox confirmation is distinct from relay acceptance and retries do not resend',async()=>{
  let sends=0,checks=0;
  const handler=createFeedback({
    origin,
    deliver:async()=>{sends++;return true;},
    confirmInbox:async id=>{
      checks++;
      return checks===1?null:checks===2?{id:'different-fixture',inbox:true}:{ok:true,id,inbox:true};
    },
  });
  for(let i=0;i<3;i++){
    const r=await request(handler);
    a.equal(r.status,202);a.deepEqual(r.data,{ok:true,code:'RECEIVED',id:fixed.id});
  }
  for(let i=0;i<2;i++){
    const r=await request(handler);
    a.equal(r.status,200);a.deepEqual(r.data,{ok:true,code:'DELIVERED',id:fixed.id});
  }
  a.equal(sends,1);a.equal(checks,3);
});

test('an inbox check in flight reports the already accepted relay without resending',async()=>{
  let release,started;
  let sends=0,checks=0;
  const checking=new Promise(resolve=>{started=resolve;});
  const proof=new Promise(resolve=>{release=resolve;});
  const handler=createFeedback({origin,deliver:async()=>{sends++;return true;},
    confirmInbox:()=>{checks++;started();return proof;}});
  a.equal((await request(handler)).data.code,'RECEIVED');
  a.equal(checks,0);
  const lookup=request(handler);
  await checking;
  const pending=await request(handler);
  a.equal(pending.status,202);
  a.deepEqual(pending.data,{ok:true,code:'RECEIVED',id:fixed.id});
  release({ok:true,id:fixed.id,inbox:true});
  a.equal(pending.headers['Retry-After'],'5');
  a.equal((await lookup).data.code,'DELIVERED');
  a.equal(sends,1);a.equal(checks,1);
});

test('accepted inbox lookups do not block another user from submitting feedback',async()=>{
  const submissions = [1,2,3,4,5].map(serial=>({
    ...fixed,id:fixed.id.slice(0,-1)+serial,
  }));
  const lookups = [];
  let start, sends=0;
  const busy=new Promise(resolve=>{start=resolve;});
  const handler=createFeedback({
    origin,
    deliver:async()=>{sends++;return true;},
    confirmInbox:id=>new Promise(resolve=>{
      lookups.push({id,resolve});
      if(lookups.length===3)start();
    }),
  });
  for(const body of submissions.slice(0,4))a.equal((await request(handler,body)).status,202);
  const waiting=submissions.slice(0,3).map(body=>request(handler,body));
  await busy;
  try {
    const receipt=await request(handler,submissions[3]);
    a.deepEqual(receipt.data,{ok:true,code:'RECEIVED',id:submissions[3].id});
    a.equal(receipt.headers['Retry-After'],'5');
    a.equal(lookups.length,3,'receipt queries retain their own concurrency cap');
    const newSubmission=await request(handler,submissions[4]);
    a.deepEqual(newSubmission.data,{ok:true,code:'RECEIVED',id:submissions[4].id});
    a.equal(sends,5,'accepted receipt queries must not resend');
  } finally {
    for(const {id,resolve} of lookups)resolve({ok:true,id,inbox:true});
    const checked=await Promise.all(waiting);
    for(const result of checked)a.equal(result.data.code,'DELIVERED');
  }
});


test('relay closes unused response bodies without waiting or confusing acceptance with arrival',{timeout:1000},async t=>{
  const relay=configuredRelay({url:'https://relay-fixture.invalid/feedback',
    apiKey:'local-unit-fixture',to:'review@example.invalid'});
  for(const status of [202,429,503]){
    let canceled=0, finish;
    const body={cancel:()=>{
      canceled++;
      if(status===503)return Promise.reject(Error('fixture body already closed'));
      return new Promise(resolve=>{finish=resolve;});
    }};
    const stub=t.mock.method(globalThis,'fetch',async()=>({status,body}));
    try {
      const accepted=await relay(fixed,new AbortController().signal);
      a.equal(accepted,status===202);
      a.equal(canceled,1,'the unused relay response body should be closed');
    } finally {
      finish?.();
      stub.mock.restore();
    }
  }
});

test('the rate-limit retry hint counts down to the existing window reset',async()=>{
  const opened=1000;
  let now=opened,sends=0;
  const handler=createFeedback({origin,clock:()=>now,deliver:async()=>{sends++;return true;}});
  for(let i=0;i<12;i++)a.equal((await request(handler)).status,202);
  now=opened+590_001;
  const blocked=await request(handler);
  a.equal(blocked.status,429);
  a.equal(blocked.headers['Retry-After'],'10');
  now=opened+599_999;
  a.equal((await request(handler)).headers['Retry-After'],'1');
  now=opened+600_000;
  a.equal((await request(handler)).status,202);
  a.equal(sends,1,'rechecking the same accepted receipt still does not resend');
});

test('temporary relay saturation does not tell a new sender to wait ten minutes',async()=>{
  const pending=[];
  let ready;
  const full=new Promise(resolve=>{ready=resolve;});
  const handler=createFeedback({origin,deliver:()=>new Promise(resolve=>{
    pending.push(resolve);if(pending.length===3)ready();
  })});
  const body=n=>({...fixed,id:fixed.id.slice(0,-1)+n});
  const inFlight=[1,2,3].map(n=>request(handler,body(n)));
  await full;
  try {
    const busy=await request(handler,body(4));
    a.equal(busy.status,429);
    a.equal(busy.data.code,'TRY_LATER');
    a.equal(busy.headers['Retry-After'],'5');
    a.equal(pending.length,3,'the intake cap still holds');
  } finally {
    for(const finish of pending)finish(true);
    await Promise.all(inFlight);
  }
  a.equal((await request(handler,body(1))).data.code,'RECEIVED');
});

test('inbox proof requires explicit ok, matching id, inbox true and no contradictory reference', async () => {
  const id=fixed.id;
  for(const proof of [{id,inbox:true},{id,ok:false,inbox:true},{id,ok:'true',inbox:true},
    {id,ok:true,inbox:true,reference:'fake'},{id:'other',ok:true,inbox:true},{id,ok:true,inbox:1}]){
    const handler=createFeedback({origin,deliver:async()=>true,confirmInbox:async()=>proof});
    await request(handler);
    a.equal((await request(handler)).data.code,'RECEIVED',JSON.stringify(proof));
  }
});

test('Gmail transport rejects a fabricated reference and reuses the server-only marker',async()=>{
  const {gmailTransport}=require('./feedback-gmail.cjs');
  let sent;
  const transport=gmailTransport(origin,async req=>{
    if(req.op==='submit')sent=req.marker;
    else a.equal(req.marker,sent);
    return {ok:true,id:req.id,inbox:true,reference:'fake'};
  });
  a.equal(await transport.deliver(fixed),true);
  a.equal(await transport.confirmInbox(fixed.id),false);
});
