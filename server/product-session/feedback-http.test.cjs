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
  let attempts=0;
  const configured=createStandalone({feedback:{origin,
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
          res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks))}));});
      req.on('error',reject);req.setTimeout(2500,()=>req.destroy(Error('fixture timeout')));req.end(bytes);
    });
  }
  function expectResult(value,status,code,id) {
    assert.equal(value.status,status);
    assert.equal(value.body.code,code);
    if(id)assert.equal(value.body.id,id);
  }
  expectResult(await post(disabled),503,'FEEDBACK_NOT_CONFIGURED');
  expectResult(await post(configured),503,'NOT_DELIVERED');
  expectResult(await post(configured),202,'RECEIVED',body.id);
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
  const bytes=Buffer.from(JSON.stringify(body));
  const post=()=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:PATH,method:'POST',
      headers:{host:'feedback-local.invalid',origin,'sec-fetch-site':'same-origin',
        'x-forwarded-proto':'https','content-type':'application/json','content-length':bytes.length}},
      res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));
        res.on('end',()=>resolve([res.statusCode,JSON.parse(Buffer.concat(chunks))]));});
    req.on('error',reject);req.setTimeout(650,()=>req.destroy(Error('local feedback route never returned')));req.end(bytes);
  });
  assert.deepEqual(await post(),[409,{ok:false,code:'STILL_PROCESSING'}]);
  assert.deepEqual(await post(),[409,{ok:false,code:'STILL_PROCESSING'}]);
  assert.equal(attempts,1,'an unresolved delivery must not be repeated');
  resolveProvider(delayedSuccess);
  assert.deepEqual(await post(),[202,{ok:true,code:'RECEIVED',id:body.id}]);
  assert.equal(attempts,delayedSuccess?1:2);
});
