'use strict';
// Only inert HTTP and local WebContents doubles. Exercise the real About handler,
// fixed-URL request code, license parser and cutoff logic. Never start Electron/server.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
function segment(a,b) {
  const i=main.indexOf(a), j=main.indexOf(b,i+1);
  assert.ok(i>=0 && j>i, a);
  return main.slice(i,j);
}
const code = [segment('const CONSOLE_URL = ', ';')+';',
  segment('async function extRequest(', 'async function extRequestRaw('),
  segment('let aboutActivitySeq = ', "trustedHandle('qf-license-bind'")].join('\n');
const licenseMod = require('../license');
const cutoff = Date.parse('2030-01-02T00:00:00+08:00');
const publicOpen = {ok:true,state:'open',entranceVisible:true,automaticExtension:false,endInclusive:'2030-01-01',directAccessText:null};
const license = { ok:true, username:'fixture',displayStatus:'正常', decision:{code:'OK',allow:true},
  hasKey:true,keyLifecycle:'activated',keyPlan:'permanent' };
const checks=[];
function check(name,value) { assert.ok(value,name); checks.push(name); }
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture() {
  const pending=[],messages=[],reads=[];
  const sender={ getURL:()=>pathToFileURL(path.join(root,'about.html')).href, isDestroyed:()=>false,
    send:(channel,data)=>messages.push([channel,data]) };
  const ctx = { __dirname:root,path,URL,Buffer,process:{platform:process.platform},licenseMod,
    ipcTrust:require('../ipc-trust'),svcUrlsMod:require('../svc-urls'),clientVersion:require('../client-version'),
    extRetryMod:require('../ext-retry'),getConsoleCookieHeader(){reads.push('cookie');throw Error('cookie read');},
    IS_TEST:false,PREVIEW:false,appQuitting:false,settings:{auth:{}},gateUsername:license.username,
    gateDecision:null,gateForced:false,viewMgr:{state:()=>({loggedIn:true})},now:cutoff-1000,
    aboutWin:{webContents:sender,isDestroyed:()=>false},Date:{parse:Date.parse,now:()=>ctx.now},
    fetchLicenseMe:async()=>licenseMod.parseMe(ctx.license),license,
    trustedHandle:(name,fn)=>{assert.equal(name,'qf-license-me');ctx.handler=fn;},
    https:{request:(url,options,cb)=>{
      const req=new EventEmitter();
      req.end=()=>pending.push({url,options,respond(http,body){
        if (!http) return req.emit('error',Error('synthetic offline'));
        const res=new EventEmitter();res.statusCode=http;cb(res);
        res.emit('data',Buffer.from(typeof body==='string'?body:JSON.stringify(body)));res.emit('end');
      }});
      req.write=()=>reads.push('unexpected body');
      return req;
    }}
  };
  vm.runInNewContext(code,ctx);
  return {ctx,sender,pending,messages,reads,load:()=>ctx.handler({sender})};
}
async function run(){
  const f=fixture();
  const response=await f.load();
  check('normal license returned without waiting for public GET',response.entryMode==='permanent' && f.messages.length===1 && f.messages[0][1]===null);
  check('single public request',f.pending.length===1);
  const req=f.pending[0];
  check('fixed HTTPS origin and path',req.url.href==='https://app.qfremote.top/growth/api/activity' && req.options.method==='GET');
  check('version only, no session lookup, body or credentials',!f.reads.length && Object.keys(req.options.headers).every(k=>k==='x-qf-client-version'));
  req.respond(200,{...publicOpen,copy:'unused',url:'unused',code:'unused'});await flush();
  check('only expiration bound forwarded',f.messages.length===2 && f.messages[1][0]==='qf-about-activity' && f.messages[1][1]===cutoff);
  f.ctx.clearAboutActivity();
  check('immediate clear',f.messages.at(-1)[1]===null);
  for (const [name,attr] of Object.entries({
    denied:{decision:{code:'G1',allow:false}}, contradictory:{decision:{code:'G1',allow:true}},
    banned:{decision:{code:'OK',allow:true,banCode:'B1'}}, forced:{forceLogout:true},
    stale:{decision:{code:'OK',allow:true,forceLogout:true}}, missing:{decision:null}, wrongUser:{username:'other'},
    expired:{keyPlan:'d1',keyExpiresMs:cutoff-1000}, inactive:{keyLifecycle:'expired'}, frozen:{displayStatus:'已冻结'},
    noTrial:{hasKey:false,trialExpiresMs:null}, expiredTrial:{hasKey:false,trialExpiresMs:cutoff-1000},
    unavailable:{ok:false}
  })) {
    const t=fixture();t.ctx.license={...license,...attr};await t.load();
    check(name,!t.pending.length && t.messages.at(-1)[1]===null);
  }
  for (const [name,attr] of Object.entries({
    pastDeadline:{now:cutoff}, gate:{gateDecision:{}}, forceGate:{gateForced:true}, preview:{PREVIEW:true},
    testBuild:{IS_TEST:true},quit:{appQuitting:true},logout:{settings:{auth:{manualLogout:true}}},
    notLoggedIn:{viewMgr:{state:()=>({loggedIn:false})}}
  })) {
    const t=fixture();Object.assign(t.ctx,attr);await t.load();
    check(name,!t.pending.length && t.messages.at(-1)[1]===null);
  }
  for (const [name,status,body] of [
    ['closed',200,{...publicOpen,state:'ended',entranceVisible:false}],['prelaunch',200,{...publicOpen,state:'not_launched'}],
    ['hidden',200,{...publicOpen,entranceVisible:false}],['invalid flag',200,{...publicOpen,ok:'true'}],
    ['unknown state',200,{...publicOpen,state:'unknown'}],['no authority',200,{...publicOpen,automaticExtension:true}],
    ['date mismatch',200,{...publicOpen,endInclusive:'2030-01-02'}],['closed text',200,{...publicOpen,directAccessText:'活动已结束'}],
    ['unavailable',503,publicOpen],['redirect',302,publicOpen],['HTML',200,'<html>'],['network error',0,null]
  ]) {
    const t=fixture();await t.load();t.pending[0].respond(status,body);await flush();
    check(name+' fails closed',t.pending.length===1 && t.messages.length===1 && t.messages[0][1]===null);
  }
  for (const [name,change] of Object.entries({
    deadline:t=>t.ctx.now=cutoff, denied:t=>t.ctx.gateDecision={}, switch:t=>t.ctx.gateUsername='other',
    differentWindow:t=>t.ctx.aboutWin.webContents={}, stale:t=>t.ctx.clearAboutActivity(),
    destroyed:t=>t.sender.isDestroyed=()=>true, wrongFile:t=>t.sender.getURL=()=>pathToFileURL(path.join(root,'devices.html')).href
  })) {
    const t=fixture();await t.load();change(t);t.pending[0].respond(200,publicOpen);await flush();
    check('suppress in-flight '+name,t.messages.every(msg=>msg[1]===null));
  }
  for(const [name,attr] of Object.entries({
    trial:{hasKey:false,trialExpiresMs:cutoff-10},timed:{keyPlan:'d7',keyExpiresMs:cutoff-10}
  })){
    const t=fixture();t.ctx.license={...license,...attr};await t.load();t.pending[0].respond(200,publicOpen);await flush();
    check(name+' bounded by entitlement',t.messages.at(-1)[1]===cutoff-10);
  }
  const fresh=fixture();
  fresh.ctx.now=cutoff-180000;
  await fresh.load(); fresh.ctx.now+=15000;fresh.pending[0].respond(200,publicOpen);await flush();
  check('one minute from start, not response',fresh.messages.at(-1)[1]===cutoff-120000);
  const stale=fixture();
  stale.ctx.now=cutoff-180000;await stale.load();stale.ctx.now+=60000;
  stale.pending[0].respond(200,publicOpen);await flush();
  check('discard stale response without polling',stale.pending.length===1 && stale.messages.every(msg=>msg[1]===null));
  const until=fixture();until.ctx.now=cutoff-1;await until.load();until.pending[0].respond(200,publicOpen);await flush();
  check('inclusive Beijing final ms',until.messages.at(-1)[1]===cutoff);
  // Run the actual local panel timer at the deadline and after a simulated suspend.
  const html=fs.readFileSync(path.join(root,'about.html'),'utf8');
  const panel={hidden:true,open:false}, listeners={};
  const clock={now:cutoff-180000}, timer={};
  const register=(name,fn)=>listeners[name]=fn;
  const script=html.slice(html.indexOf('const activityInfo ='),html.indexOf('const licRefresh ='));
  vm.runInNewContext(script, {
    document:{getElementById:()=>panel,addEventListener:register}, window:{addEventListener:register},
    Date:{now:()=>clock.now,parse:Date.parse}, qfAbout:{onActivity:fn=>listeners.show=fn},
    setTimeout:(fn,ms)=>{timer.fn=fn;timer.ms=ms;return 1;},clearTimeout:()=>{timer.fn=null;}
  });
  listeners.show(clock.now+60000); panel.open=true;
  check('render window limited to 60s',!panel.hidden && timer.ms===60000);
  clock.now+=60000;timer.fn();
  check('elapsed timer hides and collapses without refresh',panel.hidden && !panel.open && !timer.fn);
  listeners.show(clock.now+60001);
  check('renderer rejects overlong status',panel.hidden && !timer.fn);
  listeners.show(clock.now+60000);clock.now+=60000;listeners.visibilitychange();
  check('wake from suspended timer drops stale data',panel.hidden && !timer.fn);
  const res={mode:'Node HTTP doubles, no Electron or product service',passed:checks.length,total:checks.length,checks};
  if(process.env.QFTEST_OUT)fs.writeFileSync(process.env.QFTEST_OUT,JSON.stringify(res,null,2));
  console.log('PASS',checks.length);
}
run().catch(err=>{console.error(err);process.exitCode=1;});
