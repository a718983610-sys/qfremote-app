'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),ext=path.join(root,'server/ext');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-http-'));
const licDir=path.join(dir,'lic');
require(path.join(ext,'license-core')).createLicenseCore({dir:licDir,allowEmptyState:true,mirrorFile:path.join(dir,'mirror')}).save();
Object.assign(process.env,{QFEXT_NO_LISTEN:'1',QFLIC_DIR:licDir,QFEXT_DATA_DIR:path.join(dir,'data'),QFEXT_DB_FILE:path.join(dir,'no-db'),QFEXT_LEDGER_FILE:path.join(dir,'no-ledger')});
const {createExtServer}=require(path.join(ext,'server'));
let server,port;
test.before(async()=>{server=createExtServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));port=server.address().port;});
test.after(()=>new Promise(r=>{server.closeAllConnections();server.close(()=>{fs.rmSync(dir,{recursive:true,force:true});r();});}));
function request(route){return new Promise((resolve,reject)=>{
 const req=http.request({host:'127.0.0.1',port,path:route,method:'POST',headers:{'content-type':'application/json'}},res=>{
  let body='';res.on('data',c=>body+=c);res.on('end',()=>resolve({status:res.statusCode,value:JSON.parse(body)}));
 });req.on('error',reject);req.end('{}');
});}
for(const route of ['/license/api/qfcore/directory','/license/api/qfcore/session','/license/api/qfcore/view','/license/api/qfcore/native/v1','/license/api/qfcore/native-login/v1']){
 test('unconfigured real extension route reports 503 and never claims a connection: '+route,async()=>{
  const r=await request(route);assert.equal(r.status,503);assert.equal(r.value.ok,false);
  assert.match(r.value.code,/UNAVAILABLE/);assert.equal(r.value.connected,undefined);
 });
}
test('missing host input and receipt components refuse optional composition honestly',()=>{
 assert.throws(()=>createExtServer(undefined,undefined,{permits:()=>true,isTrusted:()=>true}),{code:'PRODUCT_SESSION_MISSING'});
});
test('corrupt license state prevents startup and retains original bytes',t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'connect-bad-license-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 const file=path.join(d,'state.json'),bytes='{"accounts":';fs.writeFileSync(file,bytes);
 const r=spawnSync(process.execPath,['-e','require('+JSON.stringify(path.join(ext,'server'))+')'],{encoding:'utf8',env:{...process.env,QFLIC_DIR:d},timeout:10000});
 assert.notEqual(r.status,0);assert.match(r.stderr,/LICENSE_STATE_UNAVAILABLE/);assert.equal(fs.readFileSync(file,'utf8'),bytes);assert.equal(fs.readdirSync(d).length,1);
});
