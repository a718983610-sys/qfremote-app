'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto'),{execFileSync,spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..'),fixture='windows/test/owner14-renderer/';
const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
const dig=data=>createHash('sha256').update(data).digest('hex');
const [mode,binary]=process.argv.slice(2),local=mode==='--local-rehearsal';
assert.ok([ '--windows-preflight','--windows-render','--local-rehearsal' ].includes(mode));
assert.equal(process.arch,'x64');assert.equal(process.versions.node,'24.24.0');
if(local)assert.equal(process.platform,'linux');
else{
  assert.equal(process.platform,'win32');assert.equal(process.env.RUNNER_OS,'Windows');
  assert.equal(process.env.GITHUB_REPOSITORY,'a718983610-sys/qfremote-app');
  assert.equal(process.env.GITHUB_REF,'refs/heads/ci/windows-owner14-renderer');
  assert.equal(process.env.GITHUB_EVENT_NAME,'push');assert.equal(process.env.GITHUB_SHA,git('rev-parse','HEAD'));
}
assert.equal(git('rev-parse','HEAD^1'),'b03c9c8112f612a54075dcedf835888ed1109116');
assert.equal(git('rev-parse','HEAD^1^{tree}'),'a83ef7c60132c5faa7e22e337176eb22c9edc57e');
assert.equal(git('rev-list','--parents','-n','1','HEAD').split(/\s+/).length,2);
const files=['.github/workflows/windows-owner14-renderer.yml',...['app/main.cjs','app/package.json','app/preload.cjs','run.cjs'].map(n=>fixture+n)].sort();
assert.deepEqual(git('diff','--name-only','HEAD^1','HEAD').split(/\r?\n/).sort(),files);
for(const [name,pin] of Object.entries({
  'devices.html':'27002a05f4f24bf2a12c1bc3cc7ff2c1117d19c4131aa607356ee90b69d6c65a',
  'force-update.html':'cdb2eaced1208a19b8b90345af42c3dc1c576ff46190d5111ef844407a6ebc55',
  'shared.css':'af4fc1ad545dfb1fd25eda7eae143b0c9eec457e0929a3a6b93bd4fdffac8b24',
  'build/icon.png':'cbcce18ef894a4bf862a09402f3d43f03cc5dd7953cd6006acb4864dce7c328f'
})){
  const raw=fs.readFileSync(path.join(root,'windows',name));
  assert.equal(dig(name.endsWith('.png')?raw:raw.toString('utf8').replace(/\r\n/g,'\n')),pin,name);
}
console.log('Source boundary OK: exact published parent and 4 real renderer resources.');
if(mode==='--windows-preflight')process.exit(0);
assert.ok(path.isAbsolute(binary));assert.equal(dig(fs.readFileSync(binary)),local?
  'b36c3ce9b423098a7854f4912f730b0654b41ae183818f887b8f1cd0a90725eb':'8e84549b05d27d444da2957653200d1e0ac287eff0fc5722b92835b9e0821a59');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-render-'));
try{
  const env={QFR_RENDER_DIR:dir};
  // Do not inherit workflow credentials, device config, proxy variables or Electron/Node overrides.
  const keep=new Set('PATH SYSTEMROOT WINDIR SYSTEMDRIVE COMSPEC USERPROFILE LOCALAPPDATA APPDATA TMP TEMP TMPDIR HOME LANG DISPLAY XAUTHORITY XDG_RUNTIME_DIR'.split(' '));
  for(const [k,v] of Object.entries(process.env))if(keep.has(k.toUpperCase()))env[k]=v;
  const ret=spawnSync(binary,[path.join(__dirname,'app')],{env,timeout:80000,stdio:'inherit',windowsHide:false});
  if(ret.error)throw ret.error;
  const fp=path.join(dir,'receipt.json');assert.ok(fs.existsSync(fp),'Electron did not write a renderer receipt; child status='+ret.status+', signal='+ret.signal);
  const report=JSON.parse(fs.readFileSync(fp));console.log(JSON.stringify({mode,sha:git('rev-parse','HEAD'),...report}));
  assert.equal(ret.status,0);assert.equal(report.result,'pass');assert.equal(report.checks.length,7);
  assert.equal(report.frames.length,5);assert.equal(report.networkAttempts,0);
}finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
