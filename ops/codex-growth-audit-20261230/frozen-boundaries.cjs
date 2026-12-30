'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{fork}=require('node:child_process'),{once}=require('node:events');
const {createLicenseCore}=require('../../server/ext/license-core');
const at=Date.parse('2026-12-01T00:00:00Z');
if(process.send){
  const [dir,device]=process.argv.slice(2);
  const lic=createLicenseCore({dir,mirrorFile:path.join(dir,'mirror'),clock:()=>at});
  process.send('snapshot-read');
  process.once('message',()=>{const out=lic.evaluate('alice123',at,{channel:'software',platform:'pc',deviceCode:device});process.send(out,()=>process.disconnect());});
}else{
  const test=require('node:test'),assert=require('node:assert/strict');
  function open(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'growth-frozen-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const opts={dir,allowEmptyState:true,mirrorFile:path.join(dir,'mirror'),clock:()=>at};
    const lic=createLicenseCore(opts);lic.registerSuccess('alice123','','',at);return{lic,dir,opts};}
  test('two real processes load the same frozen snapshot and reproduce an overwritten admitted slot',async t=>{
    const {lic,dir,opts}=open(t);
    const worker=async device=>{const child=fork(__filename,[dir,device],{execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
      t.after(()=>child.kill('SIGKILL'));assert.equal((await once(child,'message'))[0],'snapshot-read');return child;};
    const a=await worker('one'),b=await worker('two');
    const run=async c=>{const done=once(c,'exit'),result=once(c,'message');c.send('go');const [out]=await result;await done;return out;};
    assert.equal((await run(a)).allow,true);assert.equal((await run(b)).allow,true);
    const current=createLicenseCore(opts),hash=require('node:crypto').createHash('sha256').update('one').digest('hex');
    assert.equal(JSON.stringify(current.state()).includes(hash),false);
    assert.equal(current.buildStatusView('alice123',at).slots.pcUsed,1);
    // This passing observation documents a violated multi-writer invariant.
  });
  test('failed frozen rebind persistence reproduces divergent memory and disk and requires a transactional adapter contract',t=>{
    const {lic,opts}=open(t);
    for(const deviceCode of ['one','two'])assert.equal(lic.evaluate('alice123',at,{channel:'software',platform:'pc',deviceCode}).allow,true);
    const before=fs.readFileSync(lic._file,'utf8'),memory=JSON.stringify(lic.state());
    const rename=fs.renameSync;t.mock.method(fs,'renameSync',(a,b)=>{if(b===lic._file)throw Error('fixture disk publish failed');return rename(a,b);});
    assert.throws(()=>lic.executeRebind({username:'alice123',platform:'pc',deviceCode:'three',appealId:'fixture-rebind'},at));
    assert.equal(fs.readFileSync(lic._file,'utf8'),before);
    assert.notEqual(JSON.stringify(lic.state()),memory);
    t.mock.restoreAll();
    const restarted=createLicenseCore(opts);
    assert.equal(restarted.rebindEligibility('alice123','one','pc',at).code,'ALREADY_BOUND');
    // No frozen code is edited and this is reported as an unresolved gap.
  });
}
