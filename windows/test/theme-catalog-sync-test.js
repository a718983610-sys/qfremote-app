'use strict';
// Run the actual theme event handlers; no network, real users, device or Electron.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const catalog = require('../theme-catalog');
function section(start, end) {
  const a = main.indexOf(start), b = main.indexOf(end, a + 1);
  assert.ok(a >= 0 && b > a, start);
  return main.slice(a, b);
}
const code = [
  section('const CONSOLE_URL = ', ';') + ';',
  section('let accountThemeSeq = ', '// 系统深浅变化时，'),
  section('function clearAccountPresentation()', 'function clearAboutActivity()'),
  section('function requestVerifiedServices(username)', '// 领取成功后的落点')
].join('\n');
const flush = () => new Promise(done => setImmediate(done));
const checks = [];
function check(name, ok) { assert.ok(ok, name); checks.push(name); }
function reply(id, proActive = true, username = 'fixturea') {
  const theme = catalog.resolveTheme(id);
  return {status:200, json:{ok:true, username, proActive, selected:id, theme:{...theme}}};
}
function fixture() {
  const reads = [], sent = [], icons = [], timers = new Set();
  const s = {
    __dirname:root, URL, path, themeCatalog:catalog, IS_TEST:false, PREVIEW:false, appQuitting:false,
    gateUsername:'fixtureA', gateDecision:null, gateForced:false, settings:{theme:'system',auth:{}},
    viewMgr:{state:()=>({loggedIn:true})}, view:{webContents:{id:22,isDestroyed:()=>false}},
    homeView:{webContents:{id:25,isDestroyed:()=>false}}, win:{isDestroyed:()=>false,setIcon:p=>icons.push(path.basename(p))},
    devicesView:{webContents:{isDestroyed:()=>false,send:(...args)=>sent.push(args)}}, currentTheme:()=> 'dark',
    Date:{now:()=>s.now}, now:1000, setTimeout:(fn,ms)=>{const t={fn,ms};timers.add(t);return t;},
    clearTimeout:t=>timers.delete(t), clearAboutActivity(){}, stopDesktopWindow(){},
    accountGeneration:1, licenseCheckedSession:false, licenseCheckBusy:false, licenseErrorToastShown:false,
    maybeInstallSystemServices:async()=>({reason:"already-tried"}),
    reportDevice:async()=>null, fetchLicenseMeRaw:async()=>({username:s.gateUsername}),
    licenseMod:{resolveGateAction:()=>({kind:'none'})}, applyGateAction:async()=>false,
    hideGate(){s.gateDecision=null;}, extRequest:(...args)=>new Promise(done=>reads.push({args,done}))
  };
  vm.runInNewContext(code+'\nthis.consoleBase = CONSOLE_URL;',s);
  let event;
  s.watchThemeSelection({webRequest:{onCompleted:(_,cb)=>{event=cb;}}});
  const trigger = (op='select',opts={})=>event({statusCode:200,webContentsId:22,
    method:op==='list'?'GET':'POST',url:s.consoleBase+'theme/api/'+op,...opts});
  return {s,reads,sent,icons,timers,trigger};
}
(async () => {
  const {s,reads,sent,icons,timers,trigger}=fixture();
  check('no cold cache or renderer write',s.deviceThemeAccent()===null && !main.includes("'qf-theme-catalog-"));
  check('bundled existing icon',require('../package.json').build.files.includes('build/icon-pro.png'));
  check('hooks at window and device load',main.includes('watchThemeSelection(ses);') &&
    main.includes("viewMgr.markLoaded('devices'); sendDeviceTheme();"));
  check('account boundaries reset', ['function handleManualLogout()', 'function showGate(', 'async function processAuthPage(']
    .every(n=>section(n,'\n}').includes('clearAccountPresentation();')) &&
    section("win.on('closed',",'\n  });').includes('clearAccountTheme();'));
  await s.runLicenseGateCheck();
  assert.deepEqual(JSON.parse(JSON.stringify(reads[0].args)),['GET',s.consoleBase+'theme/api/me',null,{retries:0}]);
  reads[0].done(reply('pro-black-gold')); await flush();
  check('authorized startup read',sent.at(-1)[2].accent==='#c9a45c' && icons.at(-1)==='icon-pro.png' && timers.size===1);
  check('only style to device page',JSON.stringify(sent[0])==='["qf-theme-state","dark",{"mode":"dark","accent":"#c9a45c"}]' &&
    JSON.stringify(s.settings)==='{"theme":"system","auth":{}}');
  // The native login label may still be A while the account backing /me has changed.
  const g=fixture();
  async function supply(fields) {
    const r=reply('pro-black-gold');Object.assign(r.json,fields);
    g.trigger();g.reads.at(-1).done(r);await flush();
  }
  await supply({proUntil:null});
  check('undated active lease bounded', [...g.timers][0].ms===60000);
  await supply({username:'fixtureb'});
  check('other account clears current display despite same local label',
    !g.s.deviceThemeAccent() && !g.timers.size && g.icons.at(-1)==='icon.png');
  await supply({username:undefined});
  check('no owner no display',!g.s.deviceThemeAccent());
  await supply({proUntil:g.s.now+1432});
  check('matched owner recovers with earlier deadline',g.s.deviceThemeAccent() && [...g.timers][0].ms===1432);
  await supply({proUntil:g.s.now});
  check('already expired drops display',!g.s.deviceThemeAccent() && !g.timers.size);
  await supply({proUntil:'invalid'});
  check('malformed expiry drops display',!g.s.deviceThemeAccent());
  trigger('me',{method:'GET'});trigger('list',{webContentsId:21});trigger('select',{statusCode:403});trigger('custom/icon');
  check('only selector completions',reads.length===1);
  trigger('list'); trigger('custom',{webContentsId:25});
  reads[2].done(reply('paper',false)); await flush(); reads[1].done(reply('pro-black-gold')); await flush();
  check('latest only; no Pro lease after normal',s.deviceThemeAccent().accent==='#3a3a3a' && icons.at(-1)==='icon.png' && !timers.size);
  trigger();s.clearAccountPresentation();s.gateUsername='fixtureB';
  reads[3].done(reply('pro-gold-night'));await flush();
  check('switch drops late result',!s.deviceThemeAccent() && !timers.size && sent.at(-1)[2]===null);
  await s.recheckLicense(); reads[4].done(reply('pro-gold-night',true,'fixtureb')); await flush();
  check('fresh B after gate',s.deviceThemeAccent().accent==='#e3c078');
  const lease=[...timers][0];s.now+=lease.ms;lease.fn();
  check('expire before recheck',!s.deviceThemeAccent() && icons.at(-1)==='icon.png' && reads.length===6);
  reads[5].done(reply('classic',false,'fixtureb'));await flush();
  check('expired account returns classic',s.deviceThemeAccent().accent==='#000000' && !timers.size);
  for (const [name,r] of Object.entries({
    inactive:reply('pro-black-gold',false),unknown:reply('ai-custom'),offline:null,
    unavailable:{status:200,json:{...reply('paper').json,storageUnavailable:true}},
    mismatch:{status:200,json:{...reply('paper').json,selected:'graphite'}}
  })) {
    if (r) r.json.username = 'fixtureb';
    trigger();reads.at(-1).done(r);await flush();check(name,!s.deviceThemeAccent() && !timers.size);
  }
  trigger();s.now+=60001;reads.at(-1).done(reply('pro-black-gold',true,'fixtureb'));await flush();
  check('read deadline starts before GET',!s.deviceThemeAccent());
  trigger();s.win.isDestroyed=()=>true;s.clearAccountTheme();reads.at(-1).done(reply('pro-black-gold'));await flush();
  check('close discards response',!s.deviceThemeAccent() && !timers.size);
  const restarted=fixture();
  check('restart reads no former owner',!restarted.s.deviceThemeAccent() && !restarted.reads.length);
  for(const [name,modify] of Object.entries({test:t=>t.IS_TEST=true,preview:t=>t.PREVIEW=true,
    gate:t=>t.gateDecision={},logout:t=>t.settings.auth.manualLogout=true,quitting:t=>t.appQuitting=true})) {
    const f=fixture();modify(f.s);f.trigger();check(name+' blocks reads',!f.reads.length);
  }
  console.log(JSON.stringify({passed:checks.length,checks}));
})().catch(e=>{console.error(e);process.exitCode=1;});
