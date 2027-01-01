'use strict';
// Actual JPEG composition and private Bridge routes; mocked host sockets.
// Compare the old synchronous candidate with the worker implementation, not
// with production or a physical keyboard. Delays avoid the existing 2/s
// snapshot interval becoming the thing this test measures.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay,setImmediate:turn}=require('node:timers/promises');
const tree=process.env.QFR_TARGET_TREE||path.resolve(__dirname,'../..');
const {fixture}=require(path.join(tree,'server/assistbridge/tests/control-fixture.cjs'));
const {solidJpeg}=require(path.join(tree,'server/assistbridge/tests/helpers.cjs'));
function packet(jpeg,x=0,y=0){const b=Buffer.alloc(8+jpeg.length);b.writeUInt16BE(3);b.writeUInt16BE(b.length,2);b.writeUInt16BE(x,4);b.writeUInt16BE(y,6);jpeg.copy(b,8);return b;}
function quantile(values){const s=[...values].sort((a,b)=>a-b);const at=p=>s[Math.ceil(s.length*p)-1];return {n:s.length,p50:at(.5),p95:at(.95),p99:at(.99),max:at(1)};}
test('snapshot encoder contention with independently authorized keyboard dispatch',{timeout:180000},async t=>{
 const base=solidJpeg(1280,720,[50,80,110]),patches=[[190,120,50],[110,170,70]].map(c=>packet(solidJpeg(32,32,c),48,48));
 const {b,k,request}=await fixture(t);k.screenW=1280;k.screenH=720;k._feedBinary(packet(base));
 b._requestSharedRefresh=async()=>({ok:false,cause:'fixture-refresh-unavailable'});
 const n=Number(process.env.QFR_BENCH_N)||20,rows=[],memoryStart=process.memoryUsage(),cpuStart=process.cpuUsage(),start=performance.now();
 for(let i=0;i<n;i++){
  if(i)await delay(550);
  k._feedBinary(patches[i%2]);let completed=false;
  const scheduled=performance.now();const snapshot=request('snapshot').then(reply=>{completed=true;return reply;});
  await turn();const pendingAtDispatch=!completed;
  const input=await request('key',{vk:65});const scheduledToInputDoneMs=performance.now()-scheduled;
  const inputBeforeSnapshot=!completed;const response=await snapshot;
  assert.equal(input.code,200);assert.equal(input.body.outcome,'SENT_UNCONFIRMED');assert.equal(response.code,200);
  assert.ok(Buffer.isBuffer(response.body));
  rows.push({i,scheduledToInputDoneMs,snapshotMs:performance.now()-scheduled,pendingAtDispatch,inputBeforeSnapshot,
   jpegBytes:response.body.length,jpegSha256:createHash('sha256').update(response.body).digest('hex')});
 }
 const result={actualHost:false,actualCodec:true,actualUi:false,tree,head:execFileSync('git',['rev-parse','HEAD'],{cwd:tree,encoding:'utf8'}).trim(),
  size:[1280,720],source:'same valid JPEG base and alternating 32x32 deltas; q95 composition, no quality/scale change',
  wallMs:performance.now()-start,cpu:process.cpuUsage(cpuStart),memoryStart,memoryEnd:process.memoryUsage(),maxRssKiB:process.resourceUsage().maxRSS,
  inputQueueToResponseMs:quantile(rows.map(r=>r.scheduledToInputDoneMs)),snapshotMs:quantile(rows.map(r=>r.snapshotMs)),rows};
 if(process.env.QFR_BENCH_OUT)fs.writeFileSync(process.env.QFR_BENCH_OUT,JSON.stringify(result,null,2));
 console.log(JSON.stringify({...result,rows:undefined}));
});
