'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
for(const name of ['client-version-test','devices-test','installer-launch-test','update-test','update-override-test','svc-urls-test','views-test','license-test']){
 test('existing Windows module suite: '+name,{timeout:90000},t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-regression-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const p=spawnSync(process.execPath,[path.join(root,'windows/test',name+'.js')],{cwd:root,encoding:'utf8',timeout:80000,env:{...process.env,QFTEST_OUT:path.join(dir,'result.json')}});
  assert.equal(p.status,0,String(p.error||'')+p.stdout+p.stderr);
 });
}
test('existing USH JSON and input envelope parser tests run as a native Linux binary',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-ush-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const base=path.join(root,'windows/ush'),bin=path.join(dir,'test_ush_json');
 const cc=spawnSync('gcc',['-std=c11','-Wall','-Wextra','-I'+base,'-o',bin,path.join(base,'test/test_ush_json.c'),path.join(base,'ush_json.c')],{encoding:'utf8'});
 assert.equal(cc.status,0,cc.stderr);const run=spawnSync(bin,[],{encoding:'utf8'});assert.equal(run.status,0,run.stdout+run.stderr);assert.match(run.stdout,/0 failed/);
});
for(const name of ['test-presence.js','test-guardcheck.js'])test('existing server suite with explicitly provisioned test license state: '+name,{timeout:30000},t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-server-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const licDir=path.join(dir,'lic');require(path.join(root,'server/ext/license-core')).createLicenseCore({dir:licDir,allowEmptyState:true,mirrorFile:path.join(dir,'mirror')}).save();
 const env={...process.env,QFLIC_DIR:licDir,QFEXT_NO_LISTEN:'1',QF_FRIENDS_DATA_DIR:path.join(dir,'friends'),QFCHAT_DATA_DIR:path.join(dir,'chat')};
 const p=spawnSync(process.execPath,[path.join(root,'server/ext',name)],{cwd:root,encoding:'utf8',timeout:20000,env});
 assert.equal(p.status,0,String(p.error||'')+p.stdout+p.stderr);
});
