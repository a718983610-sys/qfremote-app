'use strict';
// Real local HTTP ingress with a trusted peer fixture and simulated mail relay.
// No production account, provider, credentials or outbound network.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {createStandalone}=require('./standalone.cjs');
const {PATH}=require('./feedback.cjs');

test('packaged feedback ingress distinguishes not open, failed relay, and accepted retry', async t=>{
  const origin='https://feedback-local.invalid';
  const body={id:'986f6bf8-7392-4dda-82f7-70f8e89c5274',type:'connection',
    title:'本地验收',description:'隔离服务验证，不会发送邮件',contact:'',honey:'',attachment:null};
  const peers=new WeakSet();
  let attempts=0, now=1000;
  const configured=createStandalone({feedback:{origin,clock:()=>now,
    verifyPeer:socket=>peers.has(socket),
    deliver:async message=>{
      assert.equal(message.id,body.id);
      return ++attempts===2;
    }}});
  configured.on('connection',socket=>peers.add(socket));
  const disabled=createStandalone();
  for (const server of [configured,disabled]) {
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
  }
  function post(server){
    const bytes=Buffer.from(JSON.stringify(body));
    return new Promise((resolve,reject)=>{
      const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:PATH,method:'POST',
        headers:{host:'feedback-local.invalid',origin,'sec-fetch-site':'same-origin',
          'x-forwarded-proto':'https','content-type':'application/json','content-length':bytes.length}},
        res=>{const chunks=[];res.on('data',c=>chunks.push(c));
          res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:JSON.parse(Buffer.concat(chunks))}));});
      req.on('error',reject);req.setTimeout(2500,()=>req.destroy(Error('fixture timeout')));req.end(bytes);
    });
  }
  function expectResult(value,status,code,id) {
    assert.equal(value.status,status);
    assert.equal(value.body.code,code);
    if(id)assert.equal(value.body.id,id);
  }
  const closed=await post(disabled);
  expectResult(closed,503,'FEEDBACK_NOT_CONFIGURED');
  assert.equal(closed.body.id,undefined);
  assert.equal(closed.headers['retry-after'],undefined,'a closed channel must not promise a retry');
  assert.equal(attempts,0);
  const failure=await post(configured);
  expectResult(failure,503,'NOT_DELIVERED',body.id);
  assert.equal(failure.headers['retry-after'],'5');
  assert.deepEqual(failure.body,{ok:false,code:'NOT_DELIVERED',id:body.id});
  assert.equal(attempts,1,'feedback is not retried in the background');
  const accepted=await post(configured);
  expectResult(accepted,202,'RECEIVED',body.id);
  assert.equal(accepted.headers['retry-after'],undefined,'without inbox verification there is no recheck hint');
  expectResult(await post(configured),202,'RECEIVED',body.id);
  for(let i=0;i<9;i++)expectResult(await post(configured),202,'RECEIVED',body.id);
  now+=592_001;
  const limited=await post(configured);
  expectResult(limited,429,'TRY_LATER');
  assert.equal(limited.headers['retry-after'],'8');
  assert.equal(limited.headers['cache-control'],'no-store');
  assert.equal(limited.body.id,undefined);
  now=601_000;
  expectResult(await post(configured),202,'RECEIVED',body.id);
  assert.equal(attempts,2,'confirmed retry must not deliver again');
});

for (const delayedSuccess of [true,false]) test(`unresolved relay returns processing; late ${delayedSuccess?'acceptance':'failure'} remains safe to check`, async t=>{
  const origin='https://feedback-local.invalid';
  const body={id:'986f6bf8-7392-4dda-82f7-70f8e89c5274',type:'other',
    title:'本地验收',description:'模拟中继无回执，不发送邮件',contact:'',honey:'',attachment:null};
  const peers=new WeakSet();
  let resolveProvider, attempts=0;
  const server=createStandalone({feedback:{origin,relayTimeoutMs:40,
    verifyPeer:socket=>peers.has(socket),
    deliver:message=>{
      assert.equal(message.id,body.id);
      if(++attempts!==1)return true;
      return new Promise(resolve=>{resolveProvider=resolve;});
    }}});
  server.on('connection',socket=>peers.add(socket));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const post=(payload=body)=>new Promise((resolve,reject)=>{
    const bytes=Buffer.from(JSON.stringify(payload));
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:PATH,method:'POST',
      headers:{host:'feedback-local.invalid',origin,'sec-fetch-site':'same-origin',
        'x-forwarded-proto':'https','content-type':'application/json','content-length':bytes.length}},
      res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));
        res.on('end',()=>resolve([res.statusCode,JSON.parse(Buffer.concat(chunks)),res.headers['retry-after']]));});
    req.on('error',reject);req.setTimeout(650,()=>req.destroy(Error('local feedback route never returned')));req.end(bytes);
  });
  try {
    assert.deepEqual(await post(),[409,{ok:false,code:'STILL_PROCESSING',id:body.id},'5']);
    assert.deepEqual(await post(),[409,{ok:false,code:'STILL_PROCESSING',id:body.id},'5']);
    const conflict=await post({...body,description:'另一个本地测试内容'});
    assert.deepEqual(conflict,[409,{ok:false,code:'INVALID_RECEIPT'},undefined]);
    assert.equal(attempts,1,'an unresolved delivery must not be repeated');
  } finally { resolveProvider?.(delayedSuccess); }
  assert.deepEqual(await post(),[202,{ok:true,code:'RECEIVED',id:body.id},undefined]);
  assert.equal(attempts,delayedSuccess?1:2);
});

test('credential-backed launcher can confirm an exact inbox receipt without sending twice',async t=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-credential-http-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'feedback.json');
  const origin='https://feedback-local.invalid';
  const relay='https://relay-fixture.invalid/receive';
  fs.writeFileSync(file,JSON.stringify({origin,relayUrl:relay,apiKey:'local-unit-fixture',
    recipient:'review@example.invalid'}),{mode:0o600});
  const id='986f6bf8-7392-4dda-82f7-70f8e89c5274';
  let sent=0,checked=0;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url.href,relay);
    assert.equal(options.headers['Idempotency-Key'],id);
    assert.equal(JSON.parse(options.body).reference,id);
    sent++;
    return {status:202};
  });
  const peers=new WeakSet();
  const server=createStandalone({feedbackCredential:{file,verifyPeer:socket=>peers.has(socket),
    confirmInbox:async (reference,signal)=>{
      assert.equal(reference,id);
      assert.equal(signal.aborted,false);
      return ++checked===1?null:{ok:true,id,inbox:true};
    }}});
  server.on('connection',socket=>peers.add(socket));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const bytes=Buffer.from(JSON.stringify({id,type:'connection',title:'本地测试',
    description:'仅使用隔离回执，不发邮件。',contact:'',honey:'',attachment:null}));
  const post=()=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:PATH,method:'POST',
      headers:{host:'feedback-local.invalid',origin,'sec-fetch-site':'same-origin',
        'x-forwarded-proto':'https','content-type':'application/json','content-length':bytes.length}},
      res=>{const chunks=[];res.on('data',c=>chunks.push(c));
        res.on('end',()=>resolve([res.statusCode,JSON.parse(Buffer.concat(chunks)),res.headers['retry-after']]));});
    req.on('error',reject);req.setTimeout(1500,()=>req.destroy(Error('loopback timeout')));req.end(bytes);
  });
  assert.deepEqual(await post(),[202,{ok:true,code:'RECEIVED',id},'5']);
  assert.deepEqual([sent,checked],[1,0], 'first acknowledgement must not wait on the mailbox');
  assert.deepEqual(await post(),[202,{ok:true,code:'RECEIVED',id},'5']);
  assert.deepEqual(await post(),[200,{ok:true,code:'DELIVERED',id},undefined]);
  assert.deepEqual(await post(),[200,{ok:true,code:'DELIVERED',id},undefined]);
  assert.deepEqual([sent,checked],[1,2]);
});
