'use strict';

// Isolated integration tests: real HTTP + ext router + real account/entitlement
// validators. The peer, identities, registry and DeviceInfo rows are synthetic.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-session-http-'));
const lic = path.join(tmp, 'lic');
fs.mkdirSync(lic);
const put = (p, v) => fs.writeFileSync(p, JSON.stringify(v), { mode: 0o600 });
put(path.join(lic, 'state.json'), { version: 1, accounts: {}, keys: {}, keyStrHashes: {} });
const now = Math.floor(Date.now() / 1000);
const loginToken = randomBytes(32).toString('hex');
const expiredToken = randomBytes(32).toString('hex');
const logoutToken = randomBytes(32).toString('hex');
const hash = t => createHash('sha256').update(t).digest('hex');
const cookie = 'qfr_ext=' + loginToken;
const subject = 'login-name-not-a-stable-id';
const expiry = (now + 300) * 1000;
put(path.join(tmp, 'sessions.json'), {
  [hash(logoutToken)]: { user: subject, siteadmin: 0, exp: expiry },
  [hash(loginToken)]: { user: subject, siteadmin: 0xffffffff, exp: expiry },
  [hash(expiredToken)]: { user: subject, siteadmin: 0xffffffff, exp: now * 1000 }
});
const env = { QFEXT_NO_LISTEN: '1', QFEXT_DATA_DIR: tmp, QFLIC_DIR: lic, QFEXT_DIR: tmp,
  QFEXT_MC_DATA_DIR: tmp, QFEXT_DB_FILE: path.join(tmp, 'empty.db'),
  QFEXT_APPEALS_FILE: path.join(tmp, 'appeals.json'),
  QFEXT_ASSISTANT_TOKEN_FILE: path.join(tmp, 'test-only-assistant.txt'),
  QFEXT_OWNER_TOKEN_FILE: path.join(tmp, 'test-only-owner.txt') };
const original = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
Object.assign(process.env, env);
after(() => {
  for (const [k, v] of Object.entries(original)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});
const { createExtServer } = require('../ext/server.js');
const origin = 'https://portal.example.invalid';
const directory = '/license/api/qfcore/directory';
const session = '/license/api/qfcore/session';
const target = 'device-A';
const identity = {account_id:'account-A', login_id:'login-A', login_generation:5};
const okDevice = { id:target, name:'办公室', platform:'windows', online:true, busy:false };
const readOnly = { ...okDevice, capabilities:['ViewDesktop'] };
const schema = 'qfr.product-session.v1';

function setup(identity = {account_id:'account-A',login_id:'login-A',login_generation:5}) {
  const h = Object.freeze({ local: true });
  const pins = {kind:'isolated', coordinator:'example-coordinator', mapping:'example-mapping',
    login:'example-login', binding:'example-binding', revocation:'example-revocation', license:'example-license'};
  const v = { now, identity: { ...identity }, seq: 9, binding: 6, mapping: 7, license: 4, revocation:'clear',
    pageRevision:12, ids:[target], lookups:0, reads:0, fetches:0, onRead:null, onFetch:null };
  const peers = new WeakSet();
  const opts = {
    origin, pins, verifyHttpsPeer: socket => peers.has(socket),
    ports:{
      clock:()=>v.now,
      resolveVerifiedLogin(ref) {
        v.lookups++;
        assert.deepEqual(ref, {sessionHash:hash(loginToken), subject, expiresAtMs:expiry});
        return { ...v.identity, loginHandle:h };
      },
      readBindingPage(handle, after, size) {
        assert.equal(handle,h); assert.equal(size,32);
        const start = after === null ? 0 : v.ids.indexOf(after) + 1;
        const ids = v.ids.slice(start, start + size);
        return { ...v.identity, revision:v.pageRevision, ids, hasMore:start + ids.length < v.ids.length };
      },
      readCheckpoint(handle, id) {
        assert.equal(handle,h);
        if (!v.ids.includes(id)) return null;
        return {schema:'qfr.account-authority.checkpoint.v1',kind:pins.kind, source_id:pins.coordinator,
          ...identity,device_id:id,mapping_revision:v.mapping,binding_revision:v.binding,
          license_revision:v.license,revocation_sequence:v.seq,observed_at_unix:now-1,valid_until_unix:now+25};
      },
      readVerifiedGrant(handle,id) {
        v.reads++;
        assert.equal(handle,h);
        const grant = {schema:'qfr.account-authority.read.v1',kind:pins.kind,
          mapping:{source_id:pins.mapping,account_id:identity.account_id,revision:v.mapping,status:'verified'},
          login:{source_id:pins.login,account_id:identity.account_id,login_id:identity.login_id,
            generation:identity.login_generation,status:'active',expires_at_unix:now+200},
          binding:{source_id:pins.binding,account_id:identity.account_id,device_id:id,revision:v.binding,grant:'shared_readonly'},
          revocation:{source_id:pins.revocation,...identity,device_id:id,binding_revision:v.binding,
            sequence:v.seq,state:v.revocation},
          license:{schema:'qfr.license-snapshot.v1',kind:pins.kind,source_id:pins.license,
            license_revision:v.license,account_id:identity.account_id,channel:'web',state:'active',
            tier:v.tier||'pro',
            quota:(v.tier||'pro')==='pro'?{pc_max:null,mobile_max:null}:{pc_max:2,mobile_max:2},
            entitlement_expires_at_ms:null,
            observed_at_ms:(now-1)*1000,valid_until_ms:(now+14)*1000}};
        v.onRead?.(grant);
        return grant;
      },
      async fetchSelected(handle, access, {signal}) {
        v.fetches++;
        assert.equal(handle,h); assert.deepEqual(access.capabilities,['ViewDesktop']);
        assert.equal(access.account_id,identity.account_id); assert.ok(signal instanceof AbortSignal);
        const row = { ...readOnly, id:access.device_id };
        if (v.onFetch) await v.onFetch(row,signal);
        return row;
      },
    }
  };
  return {v,opts,peers};
}
async function start(t, change=()=>{}, bare=false, mappedIdentity) {
  const f=setup(mappedIdentity); change(f);
  const srv=createExtServer(bare?undefined:f.opts);
  srv.on('connection', s => f.peers.add(s)); // fixture for authenticated proxy transport, NOT actual TLS
  srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  t.after(()=>{srv.closeAllConnections();srv.close();});
  const send=(route=directory,data={},headers={},method='POST')=>new Promise((resolve,reject)=>{
    const body=typeof data==='string'?data:JSON.stringify(data);
    const all={host:'portal.example.invalid',origin,cookie,'x-forwarded-proto':'https',
      'sec-fetch-site':'same-origin','content-type':'application/json','content-length':Buffer.byteLength(body),...headers};
    for (const name of Object.keys(all)) if (all[name]===null) delete all[name];
    const req=http.request({host:'127.0.0.1',port:srv.address().port,path:route,method,headers:all,agent:false}, res=>{
      const chunks=[]; res.on('data',c=>chunks.push(c)); res.on('error',reject);
      res.on('end',()=>{try{
        const raw=Buffer.concat(chunks).toString('utf8');
        assert.equal(res.headers['cache-control'],'no-store');
        assert.equal(res.headers['access-control-allow-origin'],undefined);
        assert.equal(res.headers['set-cookie'],undefined);
        for (const privateText of [loginToken,hash(loginToken),subject,'account-A','login-A','deny-SECRET','hidden-device'])
          assert.equal(raw.includes(privateText),false);
        resolve([res.statusCode,JSON.parse(raw)]);
      }catch(e){reject(e);}});
    });
    req.on('error',reject); req.end(body);
  });
  return {...f,send,srv};
}
const denied=[403,{ok:false,code:'ACCESS_DENIED'}];
const unready=[503,{ok:false,code:'QFCORE_UNAVAILABLE'}];
const expired=[401,{ok:false,code:'UNAUTHENTICATED'}];
const noSession=[503,{ok:false,code:'QFCORE_SESSION_UNAVAILABLE'}];
const invalid=[400,{ok:false,code:'BAD_REQUEST'}];

test('default ext entry reserves QFCore routes before legacy authentication',async t=>{
  const {send}=await start(t,()=>{},true);
  assert.deepEqual(await send(directory,{}, {cookie:'xid=legacy-only'}),unready);
  assert.deepEqual(await send(session,{deviceId:target}),unready);
  assert.deepEqual(await send('/health','',{},'GET'),[200,{ok:true}]);
});
test('explicit keepalive disconnect cannot be undone by a later recovery header',async t=>{
  const {send}=await start(t);
  const event=(name)=>({'x-qfr-keepalive-event':name,'x-qfr-keepalive-device':target});
  const [okStatus,okBody]=await send(directory,{},event('network-recovery'));
  assert.equal(okStatus,200);assert.equal(okBody.devices[0].id,target);
  assert.deepEqual(await send(directory,{},event('user-disconnect')),denied);
  assert.deepEqual(await send(directory,{},event('network-recovery')),denied);
  assert.deepEqual(await send(directory,{},event('still-connected')),denied);
  assert.deepEqual(await send(directory,{},event('user-disconnect')),denied);
});
test('POST directory resolves the real ext session hash, trims the reply and never claims a connection',async t=>{
  const {send,v}=await start(t);
  assert.deepEqual(await send(),[200,{ok:true,schema,devices:[okDevice],nextAfter:null}]);
  assert.ok(v.lookups>=2);assert.ok(v.reads>=2);assert.equal(v.fetches,1);
});
test('per-device preflight cannot mint a session, display URL, credentials or keyboard access',async t=>{
  const {send,v}=await start(t);
  assert.deepEqual(await send(session,{deviceId:target}),noSession);
  assert.ok(v.reads>0);assert.equal(v.fetches,0);
});
test('missing independent dependency, bad pins or wrong origin configuration fails closed',async t=>{
  for (const field of Object.keys(setup().opts.ports)) {
    const {send}=await start(t,({opts})=>{delete opts.ports[field];});assert.deepEqual(await send(),unready,field);
  }
  for(const c of [o=>o.pins.kind='fixture',o=>delete o.pins.login,o=>o.pins.license='fixture-license',
      o=>o.origin='http://portal.example.invalid',o=>o.origin+='/',o=>o.origin='https://*.example.invalid']){
    const {send}=await start(t,({opts})=>c(opts));assert.deepEqual(await send(),unready);
  }
});
test('foreign origin or host, duplicate origin, unsafe transport, cross-site fetch never reaches lookup',async t=>{
  const {send,v}=await start(t);
  for(const h of [{origin:null},{origin:'null'},{origin:origin+'/'},{origin:[origin,origin]},
    {origin:'https://untrusted.example.invalid'},{host:'untrusted.example.invalid'},{'sec-fetch-site':'same-site'},
    {'x-forwarded-proto':null},{'x-forwarded-proto':'http'},{'x-forwarded-proto':['https','http']}])
    assert.deepEqual(await send(directory,{},h),denied);
  assert.equal(v.lookups,0);
});
test('a forged Forwarded header or a Promise is not a verified TLS peer',async t=>{
  for(const peer of [undefined,()=>false,async()=>true]){
    const {send,v}=await start(t,({opts})=>opts.verifyHttpsPeer=peer);
    assert.deepEqual(await send(directory,{}, {forwarded:'proto=https'}),denied);assert.equal(v.lookups,0);
  }
});
test('Mesh-only, duplicate and expired cookies or manually logged out never reach identity or ACL',async t=>{
  const {send,v}=await start(t);
  for (const c of [null,'xid=a; xid.sig=b',cookie+'; '+cookie,cookie+'; qfr_ext_out=1',
        'qfr_ext='+expiredToken,'qfr_ext='+randomBytes(32).toString('hex'),'qfr_ext=bad'])
    assert.deepEqual(await send(directory,{}, {cookie:c}),expired);
  assert.deepEqual(await send(directory,{}, {authorization:'Bearer deny-SECRET'}),expired);
  assert.equal(v.lookups,0);assert.equal(v.fetches,0);
});
test('no claimed identity, channel, command, capability, duplicate key, query or alternate method',async t=>{
  const {send,v}=await start(t);
  for (const b of [{username:'admin'},{channel:'software'},[],{capabilities:['InputKeyboard']},
    {deviceId:target,command:'example'},'{"deviceId":"bad","deviceId":"device-A"}','{"deviceId":"../../x"}'])
    assert.deepEqual(await send(session,b),invalid);
  assert.deepEqual(await send(directory,{deviceId:target}),invalid);
  assert.deepEqual(await send(directory+'?id=x'),invalid);
  assert.deepEqual(await send('/license/api/qfcore/../../../health','',{},'GET'),invalid);
  assert.deepEqual(await send(directory,{}, {'content-type':'text/plain'}),invalid);
  assert.deepEqual(await send(directory,'',{},'GET'),invalid);
  assert.deepEqual(await send(directory,' '.repeat(1050)),[413,{ok:false,code:'BODY_TOO_LARGE'}]);
  assert.equal(v.fetches,0);
});
test('unbound, missing, rejected or revoked devices do not disclose the reason',async t=>{
  const {send,v}=await start(t);
  assert.deepEqual(await send(session,{deviceId:'hidden-device'}),denied);
  v.onRead=g=>{g.binding.grant='denied';};assert.deepEqual(await send(session,{deviceId:target}),denied);
  v.onRead=null;v.revocation='applied_revocation';assert.deepEqual(await send(session,{deviceId:target}),denied);
  v.revocation='pending';assert.deepEqual(await send(),denied);assert.equal(v.fetches,0);
});
test('account B cannot reuse A grants even if ext siteadmin is full',async t=>{
  const {send,v}=await start(t);
  v.identity.account_id='account-B';
  assert.deepEqual(await send(),denied);assert.deepEqual(await send(session,{deviceId:target}),denied);
  assert.equal(v.fetches,0);
});
test('reject stale binding, mismatched login generation, software-only entitlement and wrong identity',async t=>{
  const {send,v}=await start(t);
  for(const mutate of [g=>g.binding.revision--,g=>g.login.generation++,g=>g.license.channel='software',
         g=>g.mapping.account_id='account-B',g=>g.revocation.sequence--,g=>g.license.state='denied']) {
    v.onRead=mutate;assert.deepEqual(await send(),denied);
  }
  assert.equal(v.fetches,0);
});
test('changes or expiry across an awaited row invalidate the entire result, not just the visible row',async t=>{
  for(const change of [x=>x.mapping++,x=>x.binding++,x=>x.seq++,x=>x.license++,x=>x.now+=17,
      x=>x.now--,x=>x.identity.login_generation++,x=>x.pageRevision++,x=>x.revocation='applied_revocation']){
    const {send,v}=await start(t);v.onFetch=async()=>{await Promise.resolve();change(v);};
    const [status,body]=await send();assert.ok(status===403||status===401||status===503);
    assert.equal(body.devices,undefined);
  }
});
test('wrong row, bad shape or secret-bearing errors cannot escape the trusted fetch port',async t=>{
  const {send,v}=await start(t);
  for (const mutate of [r=>r.id='hidden-device',r=>r.online='yes',r=>r.name='<script>',
      r=>r.capabilities=[],r=>r.token='deny-SECRET',()=>{throw new Error('deny-SECRET');}]) {
    v.onFetch=mutate;assert.deepEqual(await send(),unready);
  }
});
test('same display name does not merge identities; invalid pages cannot spill adjacent devices',async t=>{
  const {send,v}=await start(t);
  v.ids=[target,'device-B'];
  const [status,out]=await send();assert.equal(status,200);assert.deepEqual(out.devices.map(d=>d.id),v.ids);
  v.ids=[target,target];assert.deepEqual(await send(),unready);
  v.ids=[];assert.deepEqual(await send(),[200,{ok:true,schema,devices:[],nextAfter:null}]);
  assert.deepEqual(await send(directory,{after:'hidden-device'}),denied);
});
test('Pro paging reaches device 257, preserving unique IDs and no 256-token truncation',async t=>{
  const {send,v}=await start(t);
  v.ids=Array.from({length:257},(_,i)=>'device-'+String(i+1).padStart(4,'0'));
  let after=null, ids=[];
  for(let n=0;n<10;n++){
    const [status,out]=await send(directory,after?{after}:{});assert.equal(status,200);assert.ok(out.devices.length<=32);
    ids.push(...out.devices.map(d=>d.id));after=out.nextAfter;if(!after)break;
  }
  assert.equal(after,null);assert.deepEqual(ids,v.ids);
});

test('a revocation during a multi-row reply prevents even starting a second fetch',async t=>{
  const {send,v}=await start(t);
  v.ids=[target,'device-B'];
  v.onFetch=()=>{v.seq++;v.revocation='applied_revocation';};
  assert.deepEqual(await send(),denied);assert.equal(v.fetches,1);
});

test('mid-flight ext logout kills the very same pending directory response',async t=>{
  const hdr='qfr_ext='+logoutToken;
  const {send,v,srv}=await start(t,({opts})=>{
    const original=opts.ports.resolveVerifiedLogin;
    opts.ports.resolveVerifiedLogin=function(ref) {
      assert.equal(ref.sessionHash,hash(logoutToken));
      return original({...ref,sessionHash:hash(loginToken)});
    };
  });
  let completed=false;
  v.onFetch=async()=>{
    const out=await fetch('http://127.0.0.1:'+srv.address().port+'/admin/api/logout',{
      method:'POST',headers:{cookie:hdr}});
    assert.equal(out.status,200);assert.equal((await out.json()).ok,true);completed=true;
  };
  assert.deepEqual(await send(directory,{}, {cookie:hdr}),expired);
  assert.equal(completed,true);
  assert.deepEqual(await send(directory,{}, {cookie:hdr}),expired);
  assert.equal(v.fetches,1);
});

test('disconnect aborts the adapter operation and releases capacity without a late response', {timeout:3000},async t=>{
  const {srv,v,send}=await start(t);
  let seen,stop;
  const entered=new Promise(resolve=>seen=resolve);
  const stopped=new Promise(resolve=>stop=resolve);
  v.onFetch=(_,signal)=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{stop();resolve();},{once:true}); seen();
  });
  const req=http.request({host:'127.0.0.1',port:srv.address().port,path:directory,method:'POST',
    headers:{host:'portal.example.invalid',origin,cookie,'x-forwarded-proto':'https',
      'content-type':'application/json','content-length':2},agent:false});
  req.on('error',()=>{});req.end('{}');
  await entered;req.destroy();await stopped;
  v.onFetch=null;
  assert.deepEqual(await send(),[200,{ok:true,schema,devices:[okDevice],nextAfter:null}]);
});

test('two pinned project validators are identical to the earlier checked source',()=>{
  for (const [file,digest] of [
    ['authority-boundary.cjs','59c45864f3f9379037e4ce24d5696937856a8ad91523faf81ffb6b6797df8de4'],
    ['license-snapshot.cjs','62a6bf803fdff9947b0228771d64fc1261635ece41fe80491d74f7721a854373']
  ]) assert.equal(hash(fs.readFileSync(path.join(__dirname,file))),digest);
});

test('there is no Mesh, K2 or external AI service fallback in the product handler',()=>{
  const src=fs.readFileSync(path.join(__dirname,'gateway.cjs'),'utf8');
  assert.doesNotMatch(src,/resolveAuth|mcConnect|validateConsoleCookie|mcFetchNodes|\/control\.ashx|\/console-engine\/|k2Gateway|\.\.\/gateway\//);
  const ext=fs.readFileSync(path.join(__dirname,'../ext/server.js'),'utf8');
  const start=ext.indexOf('async function dispatchExt');
  const product=ext.indexOf('return await product.handle(req, res)',start);
  const legacy=ext.indexOf('await resolveAuth(req)',start);
  assert.ok(start>=0&&product>start&&legacy>product);
});

test('miswired asynchronous source is refused without a late unhandled rejection',async t=>{
  const {send,v}=await start(t,({opts})=>{
    opts.ports.resolveVerifiedLogin=async()=>{throw new Error('deny-SECRET');};
  });
  assert.deepEqual(await send(),expired);assert.equal(v.fetches,0);
  await new Promise(resolve=>setImmediate(resolve));
});

test('an apparently consistent but stale authority clock cannot revive expired snapshots',async t=>{
  const {send,v}=await start(t,({opts,v})=>{
    const original=opts.ports.readCheckpoint;
    opts.ports.readCheckpoint=(...args)=>({...original(...args),observed_at_unix:v.now-1,valid_until_unix:v.now+15});
  });
  v.now=now-120;
  v.onRead=g=>{g.license.observed_at_ms=(v.now-1)*1000;g.license.valid_until_ms=(v.now+10)*1000;};
  assert.deepEqual(await send(),unready);assert.equal(v.fetches,0);
});

const viewRoute='/license/api/qfcore/view';
const viewMime='application/vnd.qfr.view-rgba.v1';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function localView({v,opts},behavior) {
  v.viewCalls=0;v.pulls=0;v.closed=0;
  opts.openReadonly=async (ident,access,ctx)=>{
    v.viewCalls++;v.viewCtx=ctx;
    assert.equal(ident.account_id,identity.account_id);
    assert.equal(ident.login_id,identity.login_id);
    assert.equal(ident.login_generation,identity.login_generation);
    assert.deepEqual(access.capabilities,['ViewDesktop']);
    assert.equal(access.device_id,target);
    assert.equal(ctx.licenseRevision,v.license);
    assert.equal(ctx.revocationSequence,v.seq);
    return {
      async next(signal){
        const n=++v.pulls;
        const frame={relayId:'0123456789abcdef0123456789abcdef',generation:1,sequence:n,width:1,height:1,rgba:Buffer.from([23,41,59,255])};
        return behavior ? behavior(v,n,frame,signal) : n<=2 ? frame : null;
      },
      async close(){v.closed++;}
    };
  };
}
function streamRequest(srv,headers={},data={deviceId:target}) {
  const body=JSON.stringify(data);
  return new Promise((resolve,reject)=>{
    const all={host:'portal.example.invalid',origin,cookie,'x-forwarded-proto':'https',
      'sec-fetch-site':'same-origin','content-type':'application/json','content-length':Buffer.byteLength(body),...headers};
    for (const name of Object.keys(all)) if(all[name]===null) delete all[name];
    const request=http.request({host:'127.0.0.1',port:srv.address().port,path:viewRoute,method:'POST',headers:all,agent:false},res=>resolve({res,request}));
    request.on('error',reject);
    request.end(body);
  });
}
async function bodyOf(res) {
  const chunks=[];
  try {for await(const c of res) chunks.push(c);} catch(e){if(e.code!=='ECONNRESET')throw e;}
  return Buffer.concat(chunks);
}
test('read-only Web transport is optional, same-origin, exact-device POST, not a backdoor to the JSON preflight',async t=>{
  const missing=await start(t);
  const unavailable=await streamRequest(missing.srv);
  assert.equal(unavailable.res.statusCode,503);
  assert.deepEqual(JSON.parse(await bodyOf(unavailable.res)),{ok:false,code:'QFCORE_SESSION_UNAVAILABLE'});
  const {srv,send,v}=await start(t,f=>localView(f));
  assert.deepEqual(await send(session,{deviceId:target}),noSession);
  for(const [headers,data,status] of [
    [{origin:'https://elsewhere.invalid'},undefined,403],
    [{cookie:null},undefined,401],
    [{},{deviceId:'foreign-device'},403],
    [{},{deviceId:target,command:'send-input'},400],
  ]){
    const {res}=await streamRequest(srv,headers,data);
    assert.equal(res.statusCode,status); await bodyOf(res);
  }
  assert.equal(v.viewCalls,0);
});
test('real ext view handler only writes bounded, monotonic same-generation pixel records and closes',async t=>{
  const {srv,v}=await start(t,f=>localView(f));
  const {res}=await streamRequest(srv);
  assert.equal(res.statusCode,200);
  assert.equal(res.headers['content-type'],viewMime);
  assert.match(res.headers['cache-control'],/no-store/);
  assert.equal(res.headers['x-accel-buffering'],'no');
  assert.equal(res.headers['access-control-allow-origin'],undefined);
  const b=await bodyOf(res);
  assert.equal(b.length,48);
  assert.equal(b.subarray(0,4).toString(),'QFV1');
  assert.equal(b.readBigUInt64BE(4),1n);assert.equal(b.readUInt32BE(12),1);assert.equal(b.readUInt32BE(16),1);
  assert.deepEqual([...b.subarray(20,24)],[23,41,59,255]);
  assert.equal(b.readBigUInt64BE(28),2n);
  assert.equal(v.closed,1);
});
test('changing account before first native frame emits no frame and closes the source',async t=>{
  const {srv,v}=await start(t,f=>localView(f,(v,n,frame)=>{v.identity={...v.identity,account_id:'account-B'};return frame;}));
  const {res}=await streamRequest(srv);
  assert.equal(res.statusCode,401);
  assert.deepEqual(JSON.parse(await bodyOf(res)),{ok:false,code:'UNAUTHENTICATED'});
  assert.equal(v.closed,1);
});
test('device revocation while waiting for another frame aborts it and never sends the pending pixels',async t=>{
  const {srv,v}=await start(t,f=>localView(f,async (v,n,frame,signal)=>{
    if(n===1)return frame;
    await delay(80);v.revocation='revoked';
    await new Promise(r=>signal.addEventListener('abort',r,{once:true}));
    v.workerAborted=true;return frame;
  }));
  const {res}=await streamRequest(srv);
  const b=await bodyOf(res); await delay(50);
  assert.equal(b.length,24);
  assert.equal(v.closed,1);assert.equal(v.workerAborted,true);
});
test('wrong native generation or malformed dimensions never reach the browser',async t=>{
  for(const edit of [f=>({...f,generation:2}),f=>({...f,width:961}),f=>({...f,rgba:Buffer.alloc(1)})]){
    const {srv,v}=await start(t,f=>localView(f,(v,n,frame)=>edit(frame)));
    const {res}=await streamRequest(srv); assert.equal(res.statusCode,503);
    await bodyOf(res);assert.equal(v.closed,1);
  }
});
test('different relay or non-advancing sequence cannot be presented as another frame',async t=>{
  for(const edit of [f=>({...f,relayId:'d123456789abcdef0123456789abcdef'}),f=>({...f,sequence:1})]){
    const {srv,v}=await start(t,f=>localView(f,async(v,n,frame)=>{if(n===1)return frame;await delay(20);return edit(frame);}));
    const {res}=await streamRequest(srv);
    assert.equal(res.statusCode,200);
    assert.equal((await bodyOf(res)).length,24); await delay(30);
    assert.equal(v.closed,1);
  }
});
test('browser disconnect cancels pending next-frame and closes exactly once',async t=>{
  const {srv,v}=await start(t,f=>localView(f,async (v,n,frame,signal)=>{
    if(n===1)return frame;
    await new Promise(r=>signal.addEventListener('abort',r,{once:true}));
    v.workerAborted=true;return frame;
  }));
  const {res,request}=await streamRequest(srv);
  await once(res,'data');
  request.destroy();
  for(let i=0;i<15&&!v.closed;i++)await delay(20);
  assert.equal(v.closed,1);
  assert.equal(v.workerAborted,true);
});

test('ext HTTP receives two real decoded QFCore frames via actual inspected native subprocess', {
  skip: !process.env.QF_NATIVE_WEB_MEMORY_WORKER, timeout:15000
},async t=>{
  const {createReadonlyProcessTransport}=require('./readonly-worker.cjs');
  const workerPath=path.resolve(process.env.QF_NATIVE_WEB_MEMORY_WORKER);
  const workerSha256=hash(fs.readFileSync(workerPath));
  const transport=createReadonlyProcessTransport({workerPath,workerSha256,serverAddress:'127.0.0.1:9',
    caPolicyPath:path.join(tmp,'unused-in-memory-fixture'),leafPin:'f'.repeat(64),
    authorizeView:()=> '42'.repeat(90)});
  t.after(()=>transport.dispose());
  const fixture={account_id:'fixture-account',login_id:'fixture-desktop-login',login_generation:4};
  const {srv,v}=await start(t,({opts,v})=>{
    v.ids=['device-a'];v.seq=13;v.binding=7;v.license=11;opts.openReadonly=transport.openReadonly;
  },false,fixture);
  const {res,request}=await streamRequest(srv,{}, {deviceId:'device-a'});
  assert.equal(res.statusCode,200);
  const pieces=[];let size=0;
  for await(const c of res){
    pieces.push(c);size+=c.length;
    if(size>=2*(20+320*200*4)){
      v.seq++; request.destroy();
      break;
    }
  }
  const bytes=Buffer.concat(pieces), width=bytes.readUInt32BE(12), height=bytes.readUInt32BE(16);
  assert.equal(width,320);assert.equal(height,200);
  const offset=20+width*height*4;
  assert.ok(bytes.length>=2*offset);
  assert.equal(bytes.subarray(0,4).toString(),'QFV1');assert.equal(bytes.subarray(offset,offset+4).toString(),'QFV1');
  assert.ok(bytes.readBigUInt64BE(offset+4)>bytes.readBigUInt64BE(4));
  assert.ok(bytes.subarray(20,offset).some((x,i)=>(i%4!==3)&&x!==0));
});


test('channel: Pro + explicit video walks video, config and header say so',async t=>{
  const {srv,v}=await start(t,f=>localView(f));
  const {res}=await streamRequest(srv,{},{deviceId:target,channel:'video'});
  assert.equal(res.statusCode,200);
  assert.equal(res.headers['x-qfr-channel'],'video');
  assert.equal(res.headers['x-qfr-channel-reason'],'PRO_ACTIVE');
  assert.equal((await bodyOf(res)).length,48);
  assert.equal(v.viewCtx.channel,'video');
  assert.equal(v.viewCtx.requestedChannel,'video');
  assert.equal(v.viewCtx.channelReason,'PRO_ACTIVE');
});
test('channel: Pro + explicit snapshot walks snapshot and paces frame pulls',async t=>{
  const {srv,v}=await start(t,f=>{localView(f);f.opts.snapshotIntervalMs=150;});
  const started=Date.now();
  const {res}=await streamRequest(srv,{},{deviceId:target,channel:'snapshot'});
  assert.equal(res.statusCode,200);
  assert.equal(res.headers['x-qfr-channel'],'snapshot');
  assert.equal(res.headers['x-qfr-channel-reason'],'SNAPSHOT_CHOSEN');
  assert.equal((await bodyOf(res)).length,48);
  assert.ok(Date.now()-started>=140,'snapshot pulls are paced, got '+(Date.now()-started)+'ms');
  assert.equal(v.viewCtx.channel,'snapshot');
});
test('channel: ordinary/expired tier + video request downgrades to snapshot, never blocks',async t=>{
  const {srv,v}=await start(t,f=>{localView(f);f.v.tier='standard';f.opts.snapshotIntervalMs=0;});
  const {res}=await streamRequest(srv,{},{deviceId:target,channel:'video'});
  assert.equal(res.statusCode,200);
  assert.equal(res.headers['x-qfr-channel'],'snapshot');
  assert.equal(res.headers['x-qfr-channel-reason'],'NOT_PRO');
  assert.equal((await bodyOf(res)).length,48);
  assert.equal(v.viewCtx.channel,'snapshot');
  assert.equal(v.viewCtx.requestedChannel,'video');
});
test('channel: legacy client without a choice walks snapshot; reversed key order works',async t=>{
  const {srv,v}=await start(t,f=>{localView(f);f.opts.snapshotIntervalMs=0;});
  const legacy=await streamRequest(srv);
  assert.equal(legacy.res.statusCode,200);
  assert.equal(legacy.res.headers['x-qfr-channel'],'snapshot');
  assert.equal(legacy.res.headers['x-qfr-channel-reason'],'CHANNEL_UNSPECIFIED');
  await bodyOf(legacy.res);
  await delay(50);v.pulls=0; // release viewing slot; fresh frame sequence
  const body='{"channel":"video","deviceId":"'+target+'"}';
  const reversed=await new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port:srv.address().port,path:viewRoute,method:'POST',
      headers:{host:'portal.example.invalid',origin,cookie,'x-forwarded-proto':'https',
        'sec-fetch-site':'same-origin','content-type':'application/json',
        'content-length':Buffer.byteLength(body)},agent:false},res=>resolve(res));
    req.on('error',reject);req.end(body);
  });
  assert.equal(reversed.statusCode,200);
  assert.equal(reversed.headers['x-qfr-channel'],'video');
  await bodyOf(reversed);
  assert.equal(v.viewCalls,2);
});
test('channel: invalid values, duplicates, extra keys and channel off the view route are refused',async t=>{
  const {srv,send,v}=await start(t,f=>localView(f));
  for(const data of [{deviceId:target,channel:'fast'},{deviceId:target,channel:'video',command:'x'},
      '{"deviceId":"'+target+'","channel":"video","channel":"snapshot"}',
      '{"channel":"video"}','{"deviceId":"'+target+'","proActive":true,"channel":"video"}']){
    const body=typeof data==='string'?data:JSON.stringify(data);
    const res=await new Promise((resolve,reject)=>{
      const req=http.request({host:'127.0.0.1',port:srv.address().port,path:viewRoute,method:'POST',
        headers:{host:'portal.example.invalid',origin,cookie,'x-forwarded-proto':'https',
          'sec-fetch-site':'same-origin','content-type':'application/json',
          'content-length':Buffer.byteLength(body)},agent:false},r=>resolve(r));
      req.on('error',reject);req.end(body);
    });
    assert.equal(res.statusCode,400,body);
    assert.deepEqual(JSON.parse(await bodyOf(res)),{ok:false,code:'BAD_REQUEST'});
  }
  assert.deepEqual(await send(directory,{channel:'video'}),invalid);
  assert.deepEqual(await send(session,{deviceId:target,channel:'video'}),invalid);
  assert.equal(v.viewCalls,0);
});
test('channel: Pro expiring mid-video ends the segment so resume lands on snapshot',async t=>{
  const {srv,v}=await start(t,f=>localView(f,async(v,n,frame)=>{
    if(n===2){await delay(60);v.tier='standard';} // expired Pro is projected as standard
    return n<=2?frame:null;
  }));
  const {res}=await streamRequest(srv,{},{deviceId:target,channel:'video'});
  assert.equal(res.statusCode,200);
  assert.equal(res.headers['x-qfr-channel'],'video');
  const b=await bodyOf(res);await delay(50);
  assert.equal(b.length,24,'only the pre-expiry frame was written');
  assert.equal(v.closed,1);
});
