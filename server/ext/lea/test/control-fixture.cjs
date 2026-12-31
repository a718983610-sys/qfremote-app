'use strict';
const fs=require('node:fs');
const http=require('node:http');
const {once}=require('node:events');
const {randomUUID}=require('node:crypto');
const {fixture,device,prefix}=require('./ai-session-fixture.cjs');
const {createLeaRoutes}=require('../lea-routes');
const {localBridge}=require('../bridge-link');
const {issueEntitlement}=require('../../../product-session/ai-guide.cjs');
const {encodeFastAuthority}=require('../../../product-session/fast-lane-gate.js');
const {fixture:kvmFixture,tile}=require('../../../assistbridge/tests/control-fixture.cjs');

async function setup(t,{numbered=false,plan,automatic=false,publisherNow=Date.now}={}) {
  const clean=[];
  const collector={after:fn=>clean.unshift(fn)};
  t.after(async()=>{ for (const fn of clean) await fn(); });
  const lea=fixture(collector,{plan});
  const nodeId='node//'+device;
  const {b,writes,file,token}=await kvmFixture(collector,{nodeId,open:false});
  const uds=http.createServer((req,res)=>b._handle(req,res));
  uds.listen(file('socket'));
  await once(uds,'listening');
  clean.unshift(()=>{uds.closeAllConnections(); uds.close();});
  const bindingsFile=file('bindings');
  const binding={account:'alice',nodeId,deviceId:'a'.repeat(64),token:token.plaintext,numberedInput:numbered};
  const save=rows=>fs.writeFileSync(bindingsFile,JSON.stringify({rows}),{mode:0o600});
  if (!automatic) save([binding]);
  const grantFile=file('control-grants');
  const {createGrantFile}=require('../../../product-session/lea-bridge-grant.cjs');
  const signingSecret=randomUUID();
  const grants=createGrantFile(grantFile,signingSecret);
  const ownsPc=(user,hash)=>user==='alice' && hash===binding.deviceId && !lea.state.disabled;
  if (automatic) {
    b._localGrants=createGrantFile(grantFile,signingSecret);
    b.tokens.revoke(token.record.id);
    lea.channel.listNodes=async()=>[{_id:nodeId}];
  }
  const secret=b.cfg.entitlementSecret='private-local-fixture-control';
  b.cfg.fastAuthorityFile=file('authority');
  const link=localBridge({socketPath:file('socket'),ownsDevice:ownsPc,
    ...(automatic ? {grants,resolveLicensedPc:(u,node)=>{
      const row=lea.core.getBinding(node);
      return row?.account_id===u && row.state==='ACTIVE' && row.license_pc_hash;
    }} : {bindingsFile})});
  const routes=createLeaRoutes(lea.core,lea.channel,{...lea.deps,controlLink:link,ownsPc,
    listVisibleDeviceIds:async()=>[device],
    publishControl:()=>fs.writeFileSync(file('authority'),encodeFastAuthority(routes.controls.rows(),secret,publisherNow())),
    issueControlTicket:(key,row)=>issueEntitlement({pro:lea.state.pro,secret,account:key.account_id,deviceId:row.deviceId,keyId:key.key_id}),
    readJsonBody:async req=>{ let buf=''; for await (const part of req) buf+=part; return JSON.parse(buf||'{}'); },
    sendJson:(res,status,json)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(json));},
  });
  const publisher=setInterval(()=>{
    fs.writeFileSync(file('authority'),encodeFastAuthority(routes.controls.rows(),secret,publisherNow()));
  },250);
  clean.unshift(()=>routes.controls.shutdown());
  clean.unshift(()=>clearInterval(publisher));
  const outer=http.createServer((req,res)=>{
    if (req.headers['x-test-console']==='owner') req.user='alice';
    routes.handle(req,res);
  });
  outer.listen(0,'127.0.0.1');
  await once(outer,'listening');
  clean.unshift(()=>{outer.closeAllConnections(); outer.close();});
  const baseUrl='http://127.0.0.1:'+outer.address().port;
  async function call(route,key,controlId,body,raw=false) {
    const headers={'x-qfr-nonce':randomUUID(),'x-qfr-request-id':randomUUID(),
      'x-qfr-timestamp':String(Math.floor(lea.state.now/1000))};
    if (key) headers.authorization='Bearer '+key;
    else headers['x-test-console']='owner';
    if (controlId) headers['x-qfr-control-id']=controlId;
    const response=await fetch(baseUrl+prefix+route,{headers,method:body?'POST':'GET',
      body:body?JSON.stringify(body):undefined, signal:AbortSignal.timeout(7000)});
    return raw?response:{status:response.status,...await response.json()};
  }
  return {...lea,baseUrl,routes,call,b,writes,link,tile,save,binding,bindingsFile,grantFile,grants};
}
module.exports={setup,device};
