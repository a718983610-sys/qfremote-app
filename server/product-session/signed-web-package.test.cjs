'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
test('packaged isolated composition imports against current standalone',()=>{
  for(const [file,key] of [
    ['signed-web-standalone','createSignedWebStandalone'],['signed-web-startup','startPreparedWeb'],
    ['signed-web-approved-site','makeApprovedWebSite'],['web-public-intake','comparePublicMaterial']
  ]) assert.equal(typeof require('./'+file+'.cjs')[key],'function');
});
test('optional launcher never listens without the independently approved materials',()=>{
  for(const n of ['signed-web-site.cjs','signed-web-approval.json']) assert.equal(fs.existsSync(path.join(__dirname,n)),false);
  const result=spawnSync(process.execPath,[path.join(__dirname,'signed-web-service.cjs')],{timeout:4000,encoding:'utf8',env:{}});
  assert.equal(result.error,undefined);
  assert.equal(result.status,1);
  assert.equal(result.stdout,'');
  assert.equal(result.stderr.trim(),'SIGNED_WEB_SERVICE_REFUSED');
});
test('default and isolated units remain separate; isolated is not auto-enabled',()=>{
  const regular=fs.readFileSync(path.join(__dirname,'qfremote-product-session.service'),'utf8');
  const isolated=fs.readFileSync(path.join(__dirname,'qfremote-product-session-isolated-web.service'),'utf8');
  assert.match(regular,/^ExecStart=.*\/standalone\.cjs$/m);
  assert.match(isolated,/^ExecStart=.*\/signed-web-service\.cjs$/m);
  assert.match(isolated,/^DynamicUser=yes$/m);
  assert.match(isolated,/^UnsetEnvironment=NODE_OPTIONS NODE_PATH$/m);
  assert.doesNotMatch(isolated,/^\[Install\]/m);
});

test('isolated signed startup can listen while an ordinary signed-out browser remains unverified', async t=>{
  const os=require('node:os');
  const https=require('node:https');
  const {createHash,generateKeyPairSync,X509Certificate}=require('node:crypto');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-signed-package-fixture-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const files=path.join(tmp,'server','product-session');
  // The isolated fixture makes no changes to the actual checkout or package marker.
  fs.mkdirSync(files,{recursive:true});
  for(const name of ['signed-web-approved-site','signed-web-startup','signed-web-standalone',
    'web-public-intake','standalone','signed-authority-ports','license-snapshot','gateway',
    'native-gateway','local-authority-wire','native-wire','native-replay-guard','authority-boundary','touch5-receipt',
    'touch5-session','view-continuity','web-keepalive-policy','feedback','host-control-consent','readonly-worker','pilot-possession']){
    fs.copyFileSync(path.join(__dirname,name+'.cjs'),path.join(files,name+'.cjs'));
  }
  const revision='1'.repeat(40);
  fs.writeFileSync(path.join(tmp,'COMMIT.txt'),revision+'\n',{mode:0o600});
  const host='qfr-candidate.invalid', origin='https://'+host, deployment='isolated-evidence';
  const key=path.join(tmp,'tls.key'),cert=path.join(tmp,'tls.crt');
  const openssl=spawnSync('openssl',['req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN='+host,'-addext','subjectAltName=DNS:'+host,'-addext','basicConstraints=critical,CA:FALSE',
    '-keyout',key,'-out',cert],{timeout:8000,encoding:'utf8'});
  assert.equal(openssl.status,0,'ephemeral HTTPS fixture not available');
  const tls={key:fs.readFileSync(key),cert:fs.readFileSync(cert)};
  const fp=data=>createHash('sha256').update(data).digest('hex');
  const roles=['login','acl','head'];
  const keyByRole=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519').publicKey]));
  const source={login:'test-isolated-login',acl:'test-isolated-acl',head:'test-isolated-head',license:'test-isolated-license'};
  const approved={schema:'qfr.web-public-intake.v1',revision,deployment,origin,source,
    validUntil:new Date(Date.now()+60000).toISOString(),
    certificateSha256:fp(new X509Certificate(tls.cert).raw),
    spkiSha256:Object.fromEntries(roles.map(r=>[r,fp(keyByRole[r].export({format:'der',type:'spki'}))]))};
  const storage={loginDir:path.join(tmp,'login'),aclDir:path.join(tmp,'acl')};
  for(const dir of Object.values(storage))fs.mkdirSync(dir,{mode:0o700});
  const never=()=>{throw Error('guest must not reach device or authority callbacks');};
  let sessionReads=0;
  const web={origin,tls,readSessionByHash:()=>{sessionReads++;return null;},fetchSelected:never,
    authority:{deployment,channel:'web',clock:()=>Math.floor(Date.now()/1000),storage,keyByRole,
      askCurrentHead:never,readCommittedCheckpoint:()=>{throw Error('unexpected checkpoint');},
      license:{readMetadata:never,ledger:{activeBansFor:never,activeKeys:never,effectiveExpiry:never,proState:never}},
      pins:{kind:'isolated',login:source.login,mapping:source.login,binding:source.acl,revocation:source.acl,
        coordinator:source.head,license:source.license}}};
  const {makeApprovedWebSite}=require(path.join(files,'signed-web-approved-site.cjs'));
  const {startPreparedWeb}=require(path.join(files,'signed-web-startup.cjs'));
  const prepared=makeApprovedWebSite({approved,web,port:0});
  const server=await startPreparedWeb(prepared);
  t.after(()=>server.close());
  assert.equal(server.address.address,'127.0.0.1');
  const fetchLoopback=(url,method='GET')=>new Promise((resolve,reject)=>{
    const body=method==='POST'?Buffer.from('{}'):null;
    const headers=body?{host,origin,'sec-fetch-site':'same-origin','content-type':'application/json',
      'content-length':body.length}:{host};
    const request=https.request({hostname:'127.0.0.1',port:server.address.port,servername:host,path:url,
      ca:tls.cert,method,headers},res=>{
      const chunks=[];res.on('data',part=>chunks.push(part));
      res.on('end',()=>resolve([res.statusCode,JSON.parse(Buffer.concat(chunks))]));
    });
    request.setTimeout(2000,()=>request.destroy(Error('loopback fixture deadline')));
    request.on('error',reject);
    request.end(body??undefined);
  });
  assert.deepEqual(await fetchLoopback('/health'),[200,{ok:true,code:'LIVE'}]);
  assert.deepEqual(await fetchLoopback('/ready'),[503,{ok:false,code:'AUTHORITY_NOT_VERIFIED'}]);
  assert.deepEqual(await fetchLoopback('/license/api/me'),[503,{ok:false,code:'WEB_LOGIN_UNAVAILABLE'}]);
  assert.deepEqual(await fetchLoopback('/license/api/qfcore/directory','POST'),[401,{ok:false,code:'UNAUTHENTICATED'}]);
  assert.equal(sessionReads,0);
  assert.deepEqual(await fetchLoopback('/api/qfr-feedback/v1','POST'),[503,{ok:false,code:'FEEDBACK_NOT_CONFIGURED'}]);
});
