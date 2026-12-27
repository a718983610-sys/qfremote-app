'use strict';
// Loopback fake-MC benchmark for the real field geometry: logical screen
// 1920x1080, full JPEG SOF 1920x1088 (MCU padding). No real device/Tokyo claim.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const root = path.resolve(__dirname, '../..');
const { startFakeMc } = require(path.join(root, 'server/assistbridge/tests/fake-mc-server.js'));
const { Bridge } = require(path.join(root, 'server/assistbridge/src/bridge.js'));
const { KvmSession } = require(path.join(root, 'server/assistbridge/src/kvm.js'));
const { TokenStore } = require(path.join(root, 'server/assistbridge/src/tokens.js'));
const NODE = 'node//faketarget';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = a => [...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];
const mean = a => a.reduce((x,y)=>x+y,0)/a.length;
function mockRes(){return{status:0,body:null,headers:null,writeHead(c,h){this.status=c;this.headers=h||{};},end(raw){this.raw=raw;if(typeof raw==='string'){try{this.body=JSON.parse(raw);}catch{}}}};}
function mockReq(method,url,headers,body){const {Readable}=require('node:stream');const req=Readable.from([Buffer.from(body===undefined?'':JSON.stringify(body))]);req.method=method;req.url=url;req.headers=headers||{};return req;}
async function kvmTrial(delay){
 const mc=await startFakeMc({nodeid:NODE});Object.assign(mc.cfg,{fullFrameHeight:1088,authcookieDelayMs:delay,nodesDelayMs:delay});
 const kvm=new KvmSession({nodeid:NODE,creds:{user:'fixture',pass:'fixture-pass'},base:mc.base});
 const t0=performance.now();let connectMs=0,totalMs=0;
 try{await kvm.connect({timeoutMs:5000});connectMs=performance.now()-t0;await kvm.settleInitialFrame({timeoutMs:5000,initialQuietMs:500,settleQuietMs:250});totalMs=performance.now()-t0;}
 finally{try{await kvm.close();}catch{}await mc.close();}
 const s=kvm.snapshot();return{connectMs,firstFrameWaitMs:totalMs-connectMs,totalMs,jpegHeight:s.jpeg?s.jpeg.readUInt16BE(0):null};
}
async function bridgeTrial(delay){
 const mc=await startFakeMc({nodeid:NODE});Object.assign(mc.cfg,{fullFrameHeight:1088,authcookieDelayMs:delay,nodesDelayMs:delay});
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-open1088-'));const secret=path.join(dir,'secret.json');fs.writeFileSync(secret,JSON.stringify({user:'fixture',pass:'fixture-pass'}));
 const b=new Bridge({tokensPath:path.join(dir,'tokens.json'),auditDir:path.join(dir,'audit'),outboxPath:path.join(dir,'outbox'),acksPath:path.join(dir,'acks'),sockPath:path.join(dir,'sock'),tcpPort:0,whitelist:[NODE],coolingPath:path.join(dir,'cooling'),disabledPath:path.join(dir,'disabled'),replayDir:path.join(dir,'replay'),configPath:path.join(dir,'config.json'),secretStorePath:secret});
 const made=TokenStore.generate('assistant',{boundNodeId:NODE,expiresAt:Date.now()+3600000});b.tokens.add(made.record);b.kvmFactory=o=>new KvmSession({...o,base:mc.base});
 try{const t0=performance.now();const res=mockRes();await b._handle(mockReq('POST','/session/open',{authorization:'Bearer '+made.plaintext},{nodeId:NODE}),res);return{status:res.status,totalMs:performance.now()-t0,openTimings:res.body&&res.body.openTimings,frameComplete:res.body&&res.body.frameComplete,error:res.body&&res.body.error};}
 finally{try{if(b.session)await b._closeSession('bench-close',b.session);}catch{}await mc.close();try{fs.rmSync(dir,{recursive:true,force:true});}catch{}}
}
(async()=>{const out={fixture:'loopback fake MeshCentral, logical1920x1080 SOF1920x1088, not real device/Tokyo',trials:5,phases:{}};for(const delay of [0,100]){const rows=[];for(let i=0;i<5;i++)rows.push(await bridgeTrial(delay));out.phases['mc_'+delay+'ms']={totalMs:{median:median(rows.map(r=>r.totalMs)),mean:mean(rows.map(r=>r.totalMs)),max:Math.max(...rows.map(r=>r.totalMs))},statuses:rows.map(r=>r.status),raw:rows};}console.log(JSON.stringify(out,null,2));})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
