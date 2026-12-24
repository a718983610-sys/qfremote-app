'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {execFileSync} = require('node:child_process');
const {once, EventEmitter} = require('node:events');
const https = require('node:https');

test('native TLS restricts loopback, paths, host and forwarded identity before dispatch', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-native-tls-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const keyFile=path.join(root,'key'), certFile=path.join(root,'cert');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt',
    'ec_paramgen_curve:P-256', '-nodes', '-days', '1', '-subj',
    '/CN=native-test', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyFile, '-out', certFile], {stdio:'ignore'});
  const {createNativeTlsServer}=require('./native-tls.cjs');
  const ext=new EventEmitter();
  let calls=0;
  ext.on('request',(req,res)=>{
    assert.equal(req.socket.encrypted,true);
    calls+=1; res.writeHead(204).end();
  });
  const config={keyFile,certFile};
  fs.chmodSync(keyFile,0o644);
  assert.throws(()=>createNativeTlsServer(config,ext));
  fs.chmodSync(keyFile,0o600);
  const server=createNativeTlsServer(config,ext);
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>server.close());
  async function call(url,headers={},method='POST'){
    const request=https.request({hostname:'127.0.0.1',port:server.address().port,path:url,method,
      agent:false,ca:fs.readFileSync(certFile),servername:'',headers:{host:'app.qfremote.top',...headers}});
    const promise=once(request,'response');
    request.end();
    const [res]=await promise;
    res.resume();return res.statusCode;
  }
  const native='/license/api/qfcore/native/v1';
  assert.equal(await call(native,{host:'other.invalid'}),403);
  assert.equal(await call(native,{'x-forwarded-for':'127.0.0.1'}),403);
  assert.equal(await call(native,{cookie:'site=true'}),403);
  assert.equal(await call(native+'?admin=1'),404);
  assert.equal(await call('/health',{},'GET'),404);
  assert.equal(await call(native,{},'GET'),404);
  assert.equal(await call(native),204);
  assert.equal(await call('/license/api/qfcore/native-login/v1'),204);
  assert.equal(await call('/license/api/qfcore/native-marker/v1',{},'GET'),204);
  assert.equal(calls,3);
});
