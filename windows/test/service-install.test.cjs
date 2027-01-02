'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {EventEmitter} = require('node:events');
const {setImmediate:next} = require('node:timers/promises');
const service = require('../service-install');
const src = fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
const start = src.indexOf('async function maybeInstallSystemServices(');
const runner = src.slice(start,src.indexOf('\n}',start)+2);

function child() {
  return Object.assign(new EventEmitter(),{stdout:new EventEmitter(),stderr:new EventEmitter()});
}
const sysPrograms={powershellPath:()=>"C:\\Program Files\\PowerShell\\powershell.exe",safeCwd:()=>'/system'};
function setup(t,timeout=1000) {
  const spawns=[], log=[], saved=[], missing=new Set();
  const installer={...service};
  const sandbox={
    process:{platform:'win32',env:{ProgramFiles:'PF'},resourcesPath:'',execPath:"C:\\O'Brien Files\\QFRemote.exe"},
    app:{getVersion:()=>'3.0.0',isPackaged:true}, __dirname:"C:\\O'Brien Files",
    gateUsername:'test-user',accountGeneration:1,IS_TEST:false,INSTALL_WAIT_MS:timeout,
    systemServicesInstallTried:false,settings:{},sysPrograms,bootLog:(...args)=>log.push(args),
    saveSettings:()=>saved.push({...sandbox.settings}),path:path.win32,
    fs:{existsSync:file=>!missing.has(path.win32.basename(file))},
    lockServiceInstalled:()=>false,syncLockOwner:async()=>({ok:true}),
    lockComponentSourceDir:()=>"C:\\O'Brien Files\\Lock",preferUnpackedPath:x=>x,
    leaPayloadSignature:()=>'pkg',leaServiceInstalled:()=>true,
    sysHelper:{loadWhitelist:()=>({files:{'install-lea.ps1':'a'.repeat(64)}}),verifyFileHash:()=>true},
    require(name) {
      if (name==='crypto') return crypto;
      if (name==='./service-install') return installer;
      if (name==='child_process') return {spawn(file,args,opts){
        const process=child();
        spawns.push({file,args,opts,process});
        return process;
      }};
      throw Error(name);
    },
  };
  vm.runInNewContext(runner,sandbox);
  t.after(()=>{for(const p of spawns)p.process.emit('close',1);});
  return {sandbox,installer,spawns,missing,log,saved,run:sandbox.maybeInstallSystemServices};
}

test('an absent account or missing file does not consume the attempt; two repairs share one verified child',async t=>{
  const {run,sandbox,spawns,saved,missing}=setup(t);
  sandbox.gateUsername='';
  assert.equal((await run()).reason,'no-owner');
  sandbox.gateUsername='fixture-account';
  for (const file of ['install.ps1','install-system-services.ps1','QFSysHelper.exe',
    'QFLockService.exe','QFLockUI.exe','qf-lockctl.exe','qf-lockupdater.exe',
    'install-lea.ps1','QFRLEA.exe','qf-lea-client.exe','QFUserHelper.exe','version.txt']) {
    missing.add(file);
    assert.equal((await run()).reason,'no-component');
    missing.clear();
  }
  sandbox.sysHelper.verifyFileHash=()=>false;
  assert.equal((await run()).reason,'hash-mismatch');
  assert.equal(saved.length,0);
  sandbox.sysHelper.verifyFileHash=()=>true;
  const first=run(), second=run(true);
  await next();
  assert.equal(spawns.length,1);
  assert.equal(saved.at(-1).systemServicesInstallState,'installing');
  const [job]=spawns;
  const script=job.args.at(-1);
  assert.ok(script.includes(saved.at(-1).systemServicesInstallAttempt));
  assert.match(script,/-Wait -PassThru/);
  assert.match(script,/O''Brien Files/);
  job.process.emit('close',1);
  assert.equal((await first).reason,'install-failed');
  assert.equal((await second).ok,false);
  assert.equal(saved.at(-1).systemServicesInstallState,'install-failed');
});

test('cancelling consent is sticky across calls and restarts; an explicit retry can finish',async t=>{
  const {run,sandbox,spawns}=setup(t);
  const first=run();
  await next();
  spawns[0].process.emit('close',1223);
  assert.equal((await first).reason,'user-cancelled');
  assert.equal((await run()).reason,'already-tried');
  sandbox.systemServicesInstallTried=false;
  assert.equal((await run()).previous,'user-cancelled');
  assert.equal(spawns.length,1);
  const forced=run(true);
  await next();
  spawns[1].process.emit('close',0);
  assert.equal((await forced).reason,'installed');
  assert.equal(sandbox.settings.systemServicesInstallState,'installed');
});

test('a timed-out installer remains the only one until a late degraded exit arrives',async t=>{
  const {run,spawns,sandbox}=setup(t,20);
  assert.equal((await run()).reason,'install-timeout');
  assert.equal((await run(true)).reason,'install-timeout');
  assert.equal(spawns.length,1);
  spawns[0].process.emit('close',2);
  await next();
  assert.equal(sandbox.settings.systemServicesInstallState,'lea-degraded');
  const nextInstall=run(true);
  await next();
  assert.equal(spawns.length,2);
  spawns[1].process.emit('close',1618);
  assert.equal((await nextInstall).reason,'install-busy');
});

test('account switch during a service query and unknown service status cannot trigger elevation',async t=>{
  const {run,installer,sandbox,spawns,saved}=setup(t);
  sandbox.lockServiceInstalled=()=>true;
  installer.inspect=async()=>({probeFailed:true});
  assert.equal((await run(true)).reason,'service-check-failed');
  installer.inspect=async()=>{sandbox.accountGeneration++;return {files:true,running:false};};
  assert.equal((await run(true)).reason,'account-changed');
  assert.equal(saved.length+spawns.length,0);
});

test('a leftover manifest with no service triggers repair even if the agent itself is present',async t=>{
  const {run,installer,sandbox,spawns}=setup(t);
  sandbox.lockServiceInstalled=()=>true;
  installer.inspect=async()=>({files:true,running:false,leaRunning:true});
  const repair=run(true);
  await next();
  assert.equal(spawns.length,1);
  spawns[0].process.emit('close',0);
  assert.equal((await repair).ok,true);
});

test('SCM, manifest and dispatcher materials are independent of remote enrollment',async t=>{
  const pf=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-inspect '));
  t.after(()=>fs.rmSync(pf,{recursive:true,force:true}));
  const lock=path.join(pf,'QFRemote','Lock');
  fs.mkdirSync(lock,{recursive:true});
  for(const name of ['QFLockService.exe','QFLockUI.exe','qf-lockctl.exe','qf-lockupdater.exe','../QFSysHelper.exe']) {
    fs.writeFileSync(path.join(lock,name),'fixture only');
  }
  const file=path.join(lock,'device.json');
  const record={ownerUsername:'fixture',nodeId:'node//TEST',serverHost:'test.invalid',serverPort:8443};
  fs.writeFileSync(file,JSON.stringify(record));
  let active='QFSysHelper\r\nQFRLEA\r\n';
  const childProcess={execFile(exe,args,opts,done){
    assert.equal(exe,sysPrograms.powershellPath());
    assert.ok(args.at(-1).includes('Get-Service'));
    assert.ok(!args.at(-1).includes('Start-Service'));
    done(null,active);
  }};
  const read=(owner='fixture')=>service.inspect({fs,childProcess,sysPrograms,programFiles:pf,owner});
  assert.equal((await read()).running,false);
  active+='QFLockSvc\r\n';
  assert.equal((await read()).running,true);
  assert.equal((await read()).registered,false);
  fs.writeFileSync(path.join(lock,'dispatcher-pubkey.txt'),'test-key-material');
  assert.equal((await read()).registration,'configured');
  const other=await read('another-user');
  assert.equal(other.registration,'owner-mismatch');
  assert.equal(other.registered,false);
  assert.ok(!JSON.stringify(other).includes('fixture'));
  fs.writeFileSync(file,'{');
  assert.equal((await read()).registration,'unreadable');
});

test('PowerShell parser passes the literal command line, waits for the elevated result and propagates exit 2',()=>{
  const args=['-File',"C:\\Program Files\\O'Brien\\install.ps1",'-Owner',"user $name '& fixture",'-LockDir','C:\\Lock Folder\\'];
  const script=service.elevationCommand(sysPrograms.powershellPath(),args);
  // The shadow function below never calls an executable, a service, or UAC.
  const stub=`
    function Start-Process {
      param($FilePath,$ArgumentList,$Verb,[switch]$Wait,[switch]$PassThru,$WindowStyle,$ErrorAction)
      if (!$Wait -or !$PassThru -or $Verb -ne 'RunAs') { throw 'missing elevated wait' }
      [Console]::WriteLine($ArgumentList)
      return [pscustomobject]@{ExitCode=2}
    }
  `;
  const r=spawnSync('pwsh',['-NoProfile','-NonInteractive','-Command',stub+'\n'+script],{encoding:'utf8',timeout:10000});
  assert.equal(r.status,2,r.stderr || String(r.error));
  assert.equal(r.stdout.trim(),args.map(x=>'"'+x+(x.endsWith('\\')?'\\':'')+'"').join(' '));
  for(const invalid of ['bad"arg','bad\narg','bad\0arg']) assert.throws(()=>service.elevationCommand('pwsh',[invalid]));
});

test('verified identity triggers a recheck after an initially empty console login',async t=>{
  const {run,sandbox,spawns,saved}=setup(t);
  const start=src.indexOf('function requestVerifiedServices(');
  vm.runInNewContext(src.slice(start,src.indexOf('\n}',start)+2),sandbox);
  sandbox.gateUsername='';
  assert.equal((await run()).reason,'no-owner');
  sandbox.gateUsername='owner';
  sandbox.requestVerifiedServices('stale');
  sandbox.settings.auth={manualLogout:true};
  sandbox.requestVerifiedServices('owner');
  await next();
  assert.equal(spawns.length+saved.length,0);
  sandbox.settings.auth.manualLogout=false;
  sandbox.requestVerifiedServices('owner');
  sandbox.requestVerifiedServices('owner');
  await next();
  assert.equal(spawns.length,1);
  spawns[0].process.emit('close',1223);
  await next();
  sandbox.requestVerifiedServices('owner');
  await next();
  assert.equal(spawns.length,1);
  assert.equal(saved.at(-1).systemServicesInstallState,'user-cancelled');
});

test('3.0 reads the current per-application LEA metadata without trusting a stale machine directory',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"QFR 设备 O'Brien "));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'LEA');
  fs.mkdirSync(dir);
  const names=['QFRLEA.exe','qf-lea-client.exe','QFUserHelper.exe'];
  for(const name of names) fs.writeFileSync(path.join(dir,name),'fixture-'+name);
  fs.writeFileSync(path.join(dir,'version.json'),'{}');
  const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const hashes=names.map(n=>n+'='+digest(path.join(dir,n))).join(';');
  let image=path.join(dir,'QFRLEA.exe');
  const cp={execFile(exe,args,opts,done) {
    assert.equal(exe,sysPrograms.powershellPath());
    const source=Buffer.from(args.at(-1),'base64').toString('utf16le');
    const stub=[
      'function Get-ItemProperty { param($LiteralPath)',
      "  if ($LiteralPath -like '*SYSTEM*') {return @{ImagePath=$env:FAKE_IMAGE}}",
      "  return @{installState='Installed'; installDir=$env:FAKE_ROOT; fileHashes=$env:FAKE_HASHES}",
      '}',
    ].join('\n');
    const res=spawnSync('pwsh',['-NoProfile','-NonInteractive','-Command',stub+'\n'+source],{
      encoding:'utf8',timeout:10000,env:{...process.env,FAKE_IMAGE:'"'+image+'"',FAKE_ROOT:dir,FAKE_HASHES:hashes}
    });
    assert.equal(res.status,0,res.stderr||String(res.error));
    done(null,res.stdout);
  }};
  const sandbox={app:{isPackaged:true},process:{execPath:path.join(root,'QFRemote.exe'),
    env:{ProgramFiles:path.join(root,'empty-old-install')}},fs,path,sysPrograms,IS_TEST:false,
    sha256File:digest,require:name=>name==='child_process'?cp:service};
  const start=src.indexOf('async function leaServiceInstalled(');
  vm.runInNewContext(src.slice(start,src.indexOf('\n}',start)+2),sandbox);
  const installed=()=>sandbox.leaServiceInstalled(true,true);
  assert.equal(await installed(),true);
  image=path.join(root,'stale','QFRLEA.exe');
  assert.equal(await installed(),false);
  image=path.join(dir,'QFRLEA.exe');
  fs.writeFileSync(path.join(dir,'QFUserHelper.exe'),'different content with same version');
  assert.equal(await installed(),false);
  cp.execFile=(exe,args,opts,done)=>done({killed:true,code:1});
  await assert.rejects(installed(),/service-check-failed/);
});
