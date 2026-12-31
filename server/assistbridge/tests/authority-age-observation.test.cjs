'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {encodeFastAuthority,inspectFastAuthority,decideFastLane}=require('../src/fast-lane-gate');
const {authorityAllows}=require('../src/ai-fast-routes');
test('a signed exact binding is not revoked by publisher age or a backward wall-clock adjustment',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-authority-age-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const secret='fixture-authority-age-secret',file=path.join(dir,'authority');
 const binding={account:'fixture',deviceId:'device-fixture',keyId:'key-fixture',nodeId:'node//AGE-FIXTURE',tokenId:'token-fixture'};
 const b={cfg:{fastAuthorityFile:file,entitlementSecret:secret,fastAuthorityGraceMs:0},tokens:{findById:()=>({boundNodeId:binding.nodeId,expiresAt:Date.now()+60000})},audit:{append(){}}};
 const sess={id:'session',generation:1,nodeId:binding.nodeId,tokenId:binding.tokenId};
 const old=encodeFastAuthority([binding],secret,Date.now()-3600000);fs.writeFileSync(file,old);
 assert.equal(authorityAllows(b,sess,binding),true,'age is not a permissions change');
 const inspected=inspectFastAuthority(old,secret,binding);assert.equal(inspected.ok,true);assert.equal(inspected.stale,true);
 const future=encodeFastAuthority([binding],secret,Date.now()+3600000);fs.writeFileSync(file,future);
 assert.equal(authorityAllows(b,sess,binding),true);assert.equal(inspectFastAuthority(future,secret,binding).clockSkew,true);
 // Real authorization changes and Pro expiry still apply immediately.
 fs.writeFileSync(file,encodeFastAuthority([],secret));assert.equal(authorityAllows(b,sess,binding),false);
 fs.writeFileSync(file,old+'x');assert.equal(authorityAllows(b,sess,binding),false);
 assert.equal(decideFastLane({source:'license',proUntil:Date.now()-1}).allow,false);
});
