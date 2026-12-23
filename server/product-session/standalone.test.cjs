'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {readFileSync}=require('node:fs');
const {createInterface}=require('node:readline');
const path=require('node:path');

test('standalone unit never starts Mesh or requires root',()=>{
  const u=readFileSync(path.join(__dirname,'qfremote-product-session.service'),'utf8');
  assert.doesNotMatch(u, new RegExp(['mesh', 'central.service'].join(''), 'i'));
  assert.match(u,/^DynamicUser=yes$/m);
  assert.match(u,/^ProtectSystem=strict$/m);
  assert.match(u,/^ExecStart=.*standalone\.cjs$/m);
});

test('clean packaged entrypoint binds loopback, distinguishes ready, never falls back', {timeout:8000},async t=>{
  const entry=path.join(__dirname,'standalone.cjs');
  const child=spawn(process.execPath,[entry],{cwd:__dirname,env:{QFPRODUCT_PORT:'0'},stdio:['ignore','pipe','pipe']});
  t.after(()=>{if(child.exitCode===null)child.kill();});
  const line=createInterface({input:child.stdout});
  const [started]=await Promise.race([once(line,'line'),once(child,'exit').then(()=>{throw Error('startup failed');})]);
  const m=/^QFPRODUCT_LISTEN 127\.0\.0\.1:(\d+)$/.exec(started);
  assert.ok(m);
  const url='http://127.0.0.1:'+m[1];
  const cases=[
    ['/health','GET',200,'LIVE'],
    ['/ready','GET',503,'AUTHORITY_NOT_CONFIGURED'],
    ['/license/api/me','GET',503,'WEB_LOGIN_UNAVAILABLE'],
    ['/license/api/me','POST',404,'NOT_FOUND'],
    ['/license/api/login','POST',404,'NOT_FOUND'],
    ['/api/qfr-feedback/v1','POST',503,'FEEDBACK_NOT_CONFIGURED'],
    ['/license/api/qfcore/directory','GET',503,'QFCORE_UNAVAILABLE'],
    ['/license/api/qfcore/signin-status','POST',503,'QFCORE_UNAVAILABLE'],
    ['/license/api/qfcore/native/v1','POST',503,'NATIVE_AUTHORITY_UNAVAILABLE'],
    ['/license/api/qfcore/native/other','POST',404,'NOT_FOUND'],
    ['/admin','GET',404,'NOT_FOUND'],
  ];
  for(const [pathname,method,status,code] of cases){
    const res=await fetch(url+pathname,{method,signal:AbortSignal.timeout(1500)});
    assert.equal(res.status,status,pathname);
    assert.equal((await res.json()).code,code,pathname);
    assert.match(res.headers.get('cache-control'),/no-store/);
  }
  const stopped=once(child,'exit');
  child.kill('SIGTERM');
  assert.deepEqual(await stopped,[0,null]);
});

test('untrusted authority composition fails closed before listen', ()=>{
  const {createStandalone}=require('./standalone.cjs');
  assert.throws(()=>createStandalone({native:{}}), /NATIVE_TLS_REQUIRED/);
  assert.throws(()=>createStandalone({feedbackCredential:{file:'/not-read.json'}}),/FEEDBACK_TRUSTED_TRANSPORT_REQUIRED/);
  assert.throws(()=>createStandalone({web:{}}), /WEB_SESSION_SOURCE_REQUIRED/);
  assert.throws(()=>createStandalone({web:{options:{},readSessionByHash:()=>null}}), /GATEWAY_CONFIGURATION_REFUSED/);
});
