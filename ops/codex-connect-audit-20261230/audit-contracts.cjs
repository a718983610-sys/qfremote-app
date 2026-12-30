'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),product=path.join(root,'server/ext/product-session');
const {decideFastLane,claimFromProState,verifyTicket}=require(path.join(product,'fast-lane-gate.js'));
const {issueEntitlement}=require(path.join(product,'ai-guide.cjs'));
const {createApiKeyDesk}=require(path.join(product,'api-key-desk.cjs'));
const {createStore,defaults,allows}=require(path.join(root,'server/ext/permission-settings'));
const {hashSecret}= {hashSecret:s=>require('node:crypto').createHash('sha256').update(s).digest('hex')};
const NOW=1900000000000,secret='owned-fixture-entitlement-secret';
for(const [name,pro,fast]of [
 ['standard',{permanent:false},false],['permanent',{permanent:true},true],
 ['one second before expiry',{proUntil:NOW+1000},true],['exact expiry',{proUntil:NOW},false],
 ['one second after expiry',{proUntil:NOW-1000},false],
])test('server Pro decision: '+name,()=>{
 const claim=claimFromProState(pro,NOW);assert.equal(decideFastLane(claim,NOW).allow,fast);
 const issued=issueEntitlement({pro,now:NOW,account:'alice',deviceId:'device-A',secret});assert.equal(issued.ok,true);assert.equal(issued.fast,fast);
 if(fast)assert.equal(verifyTicket(issued.ticket,secret,NOW).ok,true);else assert.equal(issued.fallback,'snapshot');
});
test('an owned bound key follows account Pro expiry and renewal without granting another account or device',()=>{
 const token='owned-test-device-token',deviceId=hashSecret(token),desk=createApiKeyDesk({lookupDevice:()=>({lookup:true,bound:true,owner:'alice',deviceId,tokenHash:deviceId})});
 const key=desk.generate('alice',deviceId,token);assert.equal(key.ok,true);assert.equal(desk.verify('bob',key.id,key.secret).ok,false);
 assert.equal(desk.verify('alice',key.id,key.secret).deviceId,deviceId);
 const a=issueEntitlement({pro:{proUntil:NOW+1000},now:NOW,account:'alice',deviceId,secret});
 assert.equal(verifyTicket(a.ticket,secret,NOW+1000).ok,false);
 assert.equal(issueEntitlement({pro:{proUntil:NOW+1000},now:NOW+1000,account:'alice',deviceId,secret}).fallback,'snapshot');
 assert.equal(desk.verify('alice',key.id,key.secret).ok,true,'Pro expiry must not revoke basic credential');
 const b=issueEntitlement({pro:{proUntil:NOW+100000},now:NOW+1000,account:'alice',deviceId,secret});assert.equal(b.fast,true);
 assert.equal(desk.generate('alice','f'.repeat(64),token).ok,false);
});
test('all user API permissions default to allow and explicit input off does not turn screen off',()=>{
 const ctx={owner:true,credentialValid:true};for(const key of ['screen','input','clipboard','files','audio','system'])assert.equal(allows(defaults(),key,ctx).ok,true);
 const d=defaults();d.items.input=false;assert.equal(allows(d,'input',ctx).ok,false);assert.equal(allows(d,'screen',ctx).ok,true);
});
for(const value of ['{"broken":','[]','{"alice":{"generation":1,"settings":{}}}'])test('damaged permission state refuses writes and retains original bytes: '+value,t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-permissions-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'permissions.json');fs.writeFileSync(file,value);const store=createStore(file);
 assert.equal(store.check('alice','ui.click').reason,'permission-store-unavailable');assert.throws(()=>store.set('alice',{master:true}));assert.equal(fs.readFileSync(file,'utf8'),value);
});
test('missing native read-only component reports unavailable instead of inventing pixels',()=>{
 const {inspectWorker}=require(path.join(product,'readonly-worker.cjs'));assert.throws(()=>inspectWorker('/workspace/connect-audit/does-not-exist','a'.repeat(64)),/ENOENT|unavailable/);
});
test('malformed native configuration refuses assembly and preserves its source file',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-native-config-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'config.json'),bytes='{"gateway":';fs.writeFileSync(file,bytes);
 const {loadNativeProdConfig}=require(path.join(product,'native-prod-assembly.cjs'));
 assert.throws(()=>loadNativeProdConfig(file,path.join(dir,'not-a-key.pem')));assert.equal(fs.readFileSync(file,'utf8'),bytes);
});
test('missing real host receipt/session composition is a visible capability gap',()=>{
 const {loadProductSession}=require(path.join(root,'server/ext/product-session-path'));
 for(const name of ['touch5-receipt.cjs','touch5-session.cjs'])assert.throws(()=>loadProductSession(name,path.join(root,'server/ext/server.js')),{code:'PRODUCT_SESSION_MISSING'});
});
test('Pro desktop opening must ask video or snapshot',{todo:'G1: channel selection is not connected to a real fast-video provider'},async t=>{
 const{loadApp}=await import(path.join(root,'server/webapp/tests/unit/load-app.mjs'));const{run}=loadApp(t);
 run("S.user='alice';S.auth='in';S.license={entitlement:{proActive:true,permanent:true}};window.asked=0;showModal=()=>window.asked++;navigate=()=>{};openSession('desktop',{name:'Computer',nodeid:'device-A'});");
 assert.equal(run('window.asked'),1);
});
test('running Android clients must automatically advance after a validated newer release',{todo:'G5: existing policy is remind-only; automatic installation and session handoff are not wired'},t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-update-policy-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const code=[
  'import '+JSON.stringify(path.join(root,'android-app/lib/core/update_policy.dart'))+';',
  'import '+JSON.stringify(path.join(root,'android-app/lib/core/manifest.dart'))+';',
  "void main(){const e=ReleaseEntry(version:'9.9.9',notes:'fixture',url:'https://app.qfremote.top/fixture.apk',sha256:'fixture',size:1);final d=decideUpdate(currentVersion:'1.0.0',manifestEntry:e,pendingVersion:null,isLaunchCheck:false);assert(d!=UpdateDecision.remind);}",
 ].join('\n');
 const file=path.join(dir,'check.dart');fs.writeFileSync(file,code);const r=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});
 assert.equal(r.status,0,String(r.error||'')+r.stdout+r.stderr);
});
