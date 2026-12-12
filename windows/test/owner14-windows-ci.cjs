'use strict';
// Narrow display and inert file-update test. Does not start Electron, run an installer,
// open a remote session, change machine settings or use a customer account.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const win = path.join(root, 'windows');
const productTree = 'cfac60ba41881645781af5422adf538fe06e5f24';
const shared = 'ad1aba69147477bf7e87a3336942963d6fe0ad31';
const permitted = ['.github/workflows/windows-owner14-smoke.yml', 'windows/test/owner14-windows-ci.cjs'];
const mode = process.argv[2];
assert.ok(['--preflight', '--windows-smoke', '--local-rehearsal'].includes(mode), 'Pass an explicit test mode');
const rehearsal = mode === '--local-rehearsal';
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const dig = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const read = file => fs.readFileSync(path.join(win, file));
const result = [];
async function test(name, operation) {
  await operation();
  result.push(name);
  console.log('PASS:', name);
}
function boundary() {
  if (!rehearsal) {
    assert.equal(process.platform, 'win32');
    assert.equal(process.arch, 'x64');
    assert.equal(process.env.GITHUB_REPOSITORY, 'a718983610-sys/qfremote-app');
    assert.equal(process.env.GITHUB_REF, 'refs/heads/ci/windows-owner14-smoke');
    assert.equal(process.env.GITHUB_EVENT_NAME, 'push');
    assert.equal(process.env.RUNNER_OS, 'Windows');
    assert.equal(process.versions.node, '24.24.0');
    assert.equal(git('rev-parse', 'HEAD'), process.env.GITHUB_SHA);
  }
  assert.equal(git('rev-parse', 'HEAD^1^{tree}'), productTree);
  assert.equal(git('rev-parse', 'HEAD^1^1'), shared);
  assert.equal(git('rev-list', '--parents', '-n', '1', 'HEAD').split(/\s+/).length, 2);
  assert.equal(git('rev-list', '--parents', '-n', '1', 'HEAD^1').split(/\s+/).length, 2);
  assert.deepEqual(git('diff', '--name-only', 'HEAD^', 'HEAD').split(/\r?\n/).sort(), permitted);
}
function dependencies() {
  const pkg = JSON.parse(read('package.json')), lock = JSON.parse(read('package-lock.json'));
  // Verify canonical Git blobs and the effective checkout; Windows may check text out with CRLF.
  const pins = {
    'package.json': 'ce0156b66f96d0bc0c8fc63328dff8b0a35c905eb7d8bf0163bfc511257d881e',
    'package-lock.json': 'be8f63852b4dc3109d475006f291bafa2dd42cb37c5c343492974797124d9d37'
  };
  for (const [name, expected] of Object.entries(pins)) {
    assert.equal(dig(execFileSync('git', ['-C', root, 'cat-file', 'blob', 'HEAD:windows/' + name])), expected);
    assert.equal(dig(read(name).toString('utf8').replace(/\r\n/g, '\n')), expected);
  }
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(pkg.devDependencies.jsdom, '26.1.0');
  assert.equal(lock.packages['node_modules/jsdom'].version, '26.1.0');
  assert.equal(pkg.version, '3.0.0');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'version.json'))).version, pkg.version);
  for (const dep of Object.values(lock.packages)) {
    if (dep.resolved) {
      assert.equal(new URL(dep.resolved).origin, 'https://registry.npmjs.org');
      assert.match(dep.integrity, /^sha512-/);
    }
  }
}
function brand() {
  const pins = {
    'build/icon-1024.png': '6ce743f4a9042b114eea67c38592d124ebc27c93b39db0855feefea1c6dbe3c0',
    'build/icon.png': 'cbcce18ef894a4bf862a09402f3d43f03cc5dd7953cd6006acb4864dce7c328f',
    'build/icon.ico': 'd3f9c7c0b2bcf1dd33844ced2def57c6fc5b532b0b0f53bb162b19e35e8ed63d',
    'icon.ico': 'd3f9c7c0b2bcf1dd33844ced2def57c6fc5b532b0b0f53bb162b19e35e8ed63d'
  };
  for (const [file, expected] of Object.entries(pins)) assert.equal(dig(read(file)), expected, file);
}
function sourceShell(JSDOM, name, initialize) {
  // Outside-only means no automatically executing <script> or fetching subresources.
  const dom = new JSDOM(read(name + '.html').toString('utf8'), {
    runScripts: 'outside-only', url: 'http://127.0.0.1/' + name + '.html?t=dark',
    pretendToBeVisual: true
  });
  try {
    const w = dom.window;
    w.fetch = () => { throw Error('Unexpected renderer network request'); };
    w.WebSocket = class { constructor() { throw Error('Unexpected renderer socket'); } };
    initialize(w);
    const scripts = [...w.document.querySelectorAll('script')];
    assert.ok(scripts.length > 0 && scripts.every(s => !s.hasAttribute('src')));
    for (const s of scripts) new vm.Script(s.textContent, { filename: name + ':inline' })
      .runInContext(dom.getInternalVMContext(), { timeout: 2000 });
    return dom;
  } catch (error) { dom.window.close(); throw error; }
}
async function softUpdateDOM(JSDOM) {
  let stateHandler, opens = 0;
  const state = { phase: 'downloaded', manifest: { version: '99.0.0', notes: 'offline' }, download: { kind: 'installer', file: 'inert.fixture' } };
  const dom = sourceShell(JSDOM, 'about', w => {
    w.qfAbout = {
      onTheme: fn => fn('dark'), getAutoLaunch: async () => false, getUpdateSettings: async () => ({}),
      getUpdateState: async () => state, onUpdateState: fn => { stateHandler = fn; }, onUpdateProgress() {},
      openInstaller() { opens++; stateHandler({...state, error:'Fixture: launch not confirmed'}); }
    };
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    const doc = dom.window.document, btn = doc.querySelector('#openInst');
    assert.equal(doc.querySelector('img[data-qfr-brand="standard-a"]').getAttribute('src'), 'build/icon.png');
    assert.equal(btn.textContent, '安装更新并重启'); assert.equal(btn.disabled, false);
    btn.click(); assert.equal(opens, 1); assert.equal(doc.querySelector('#updRes').textContent, 'Fixture: launch not confirmed');
    assert.equal(btn.disabled, false);
  } finally { dom.window.close(); }
}
async function forceUpdateDOM(JSDOM) {
  let draw, opens = 0; const state = { phase:'downloaded' };
  const dom = sourceShell(JSDOM, 'force-update', w => {
    w.qfForce = { onState(fn){draw = fn;}, getState:async () => state, onProgress(){},
      openInstaller(){opens++;draw({...state,error:'Fixture: launch not confirmed'});},
      release(){throw Error('Unexpected release');} };
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    const doc=dom.window.document, btn=doc.querySelector('#forceBtn');
    assert.equal(btn.textContent,'安装更新并重启'); btn.click(); assert.equal(opens,1);
    assert.equal(doc.querySelector('#res').textContent,'Fixture: launch not confirmed');
    assert.equal(btn.disabled,false); assert.ok(doc.querySelector('#releaseBtn').classList.contains('hidden'));
  } finally { dom.window.close(); }
}
function connectivity() {
  const { normalizeNodes } = require('../devices');
  const samples=[0,1,2,3,4,5,'3',null,-1,1.5];
  const model=normalizeNodes({g:samples.map((conn,i)=>({_id:'node//test-'+i, name:String(i).padStart(2,'0'),conn}))},{});
  assert.equal(model.onlineCount,3);
  assert.deepEqual(model.groups[0].devices.map(d=>d.online),samples.map(n=>n===1||n===3||n===5));
}
async function safeDownloads() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-ordinary-smoke-'));
  const old=Buffer.from('keep existing file'), bytes=Buffer.from('inert, never executed');
  const srv=http.createServer((req,res)=>{
    if (req.method!=='GET'||req.url!=='/release.fixture'||req.headers.range) {res.writeHead(400).end();return;}
    res.writeHead(200,{'Content-Length':bytes.length});res.end(bytes);
  });
  try {
    await new Promise((ok,bad)=>srv.once('error',bad).listen(0,'127.0.0.1',ok));
    const url='http://127.0.0.1:'+srv.address().port+'/release.fixture';
    process.env.QFREMOTE_RELEASE_URL=url; // Set before loading the product module: loopback test only.
    const {downloadUpdate}=require('../update');
    const manifest={url,sha256:dig(bytes),size:bytes.length};
    const existing=path.join(dir,'release.fixture');fs.writeFileSync(existing,old);
    await assert.rejects(downloadUpdate({...manifest,sha256:'0'.repeat(64)},dir));
    assert.deepEqual(fs.readFileSync(existing),old);
    const complete=await Promise.all([downloadUpdate(manifest,dir),downloadUpdate(manifest,dir)]);
    assert.notEqual(complete[0].file,complete[1].file);
    for (const item of complete) {
      const relative=path.relative(dir,item.file);
      assert.ok(relative && !path.isAbsolute(relative) && relative.split(path.sep)[0]!=='..');
      assert.notEqual(item.file,existing);assert.equal(item.size,bytes.length);assert.equal(item.sha256,manifest.sha256);
      assert.deepEqual(fs.readFileSync(item.file),bytes);
    }
    assert.deepEqual(fs.readFileSync(existing),old);
  } finally {
    if(srv.listening)await new Promise(ok=>srv.close(ok));
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
(async()=>{
  await test('exact product tree, shared grandparent and two-file wrapper',boundary);
  await test('pinned product version, lock and registry',dependencies);
  await test('four frozen Windows icon hashes',brand);
  if(mode!=='--preflight') {
    const {JSDOM}=require('jsdom');assert.equal(require('jsdom/package.json').version,'26.1.0');
    await test('about page: inert installer failure remains retryable',()=>softUpdateDOM(JSDOM));
    await test('mandatory update page: failure does not unlock release',()=>forceUpdateDOM(JSDOM));
    await test('offline device bitmask, no remote operations',connectivity);
    await test('loopback updater: corrupt/parallel preserve preexisting bytes',safeDownloads);
  }
  console.log(JSON.stringify({mode,sha:git('rev-parse','HEAD'),os:process.platform,kernel:os.release(),arch:process.arch,node:process.versions.node,checks:result.length,result:'pass',noInstaller:true}));
})().catch(error=>{console.error('FAIL:',error.message);process.exitCode=1;});
