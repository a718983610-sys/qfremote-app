'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {edgeRegistrationIP,publicRegistrationIP}=require('../registration-ip.cjs');
const {createLicenseCore}=require('./license-core.js');
const A='93.184.216.34', B='93.184.216.35', T=1800000000000;
function core(t,opts={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-registration-fixture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return createLicenseCore({dir,mirrorFile:path.join(dir,'mirror.json'),allowEmptyState:true,...opts});
}
test('trusted edge admits a canonical visitor address; unknown and internal addresses are not quota keys',()=>{
  for(const internal of ['127.0.0.1','::ffff:127.0.0.1','::1','10.1.2.3','172.31.1.1','192.168.1.3','100.64.0.3','fc00::1','fe80::1','192.0.2.1','']) {
    a.equal(publicRegistrationIP(internal), '');
  }
  a.equal(edgeRegistrationIP({socket:{remoteAddress:'::1'},headersDistinct:{'cf-connecting-ip':[A]}},new Set()),A);
  a.equal(edgeRegistrationIP({socket:{remoteAddress:'::1'},headersDistinct:{}},new Set()),'');
  a.equal(publicRegistrationIP(A,new Set([A])),'');
  a.equal(publicRegistrationIP('::ffff:'+B),B);
  a.equal(publicRegistrationIP('2606:4700:0000:0000:0000:0000:0000:1111'),'2606:4700::1111');
});
test('register check and success omit server IP while keeping device limits and actual visitor limits',t=>{
  const lic=core(t,{registrationServerIPs:[B]});
  lic.registerSuccess('fixture01','device-A','127.0.0.1',T);
  lic.registerSuccess('fixture02','device-B',B,T);
  lic.registerSuccess('fixture03','device-C',A,T);
  a.deepEqual(Object.keys(lic.state().regLedger.byIp),[A]);
  lic.state().regLedger.byIp['127.0.0.1']={username:'fixture01',at:T}; // old confirmed polluted entry
  a.equal(lic.registerCheck('','127.0.0.1').allow,true);
  a.equal(lic.registerCheck('device-A',B).reason,'device');
  a.equal(lic.registerCheck('',A).reason,'ip');
});
test('deletion clears both indexes only for the attested disabled subject, preserving other entries',t=>{
  let approved=null;
  // Use an explicit fixture server inventory, unrelated to A/B. Sandboxed
  // runners may deny networkInterfaces(); that must not drop fixture IP rows.
  const lic=core(t,{registrationServerIPs:['203.0.113.24'],verifyClosedRegistrationRows:()=>approved});
  lic.registerSuccess('fixture01','device-A',A,T);
  lic.registerSuccess('fixture02','device-B',B,T);
  const request={account:'fixture01',subject:'subject-A'};
  a.equal(lic.purgeRegistrationLedger(request).ok,false);
  approved={...request,rows:[{bucket:'byDevice',key:'device-A',at:T}]};
  a.equal(lic.purgeRegistrationLedger(request).ok,false);
  a.equal(lic.registerCheck('',A).reason,'ip');
  approved.rows.push({bucket:'byIp',key:A,at:T});
  a.equal(lic.purgeRegistrationLedger({...request,subject:'other-owner'}).ok,false);
  a.equal(lic.purgeRegistrationLedger(request).removed,2);
  a.equal(lic.registerCheck('',A).allow,true);
  a.equal(lic.registerCheck('device-A','').allow,true);
  a.equal(lic.registerCheck('device-B','').reason,'device');
  a.equal(lic.registerCheck('',B).reason,'ip');
});
