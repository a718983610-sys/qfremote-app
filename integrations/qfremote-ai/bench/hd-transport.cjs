'use strict';
// Local-only transport benchmark. Uses encoded FFmpeg test patterns and the
// real LEA HTTP + private socket + KVM + SDK paths. No desktop or WAN.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {setTimeout:pause}=require('node:timers/promises');
const {createClient}=require('../sdk');
const {setup,device}=require('../../../server/ext/lea/test/control-fixture.cjs');
const duration=Number(process.env.QFR_HD_MS) || 10000;
const refs=process.env.QFR_TILE_REFS!=='0';
const interval=Number(process.env.QFR_MOVE_MS) || 200;
const fps=60;
const maxSessionMs=Number(process.env.QFR_REOPEN_MS) || 1800000;
const inject=process.env.QFR_PUBLISHER_STALL==='1';
const restartHost=process.env.QFR_HD_HOST_RESTART==='1';
const encodedHeight=process.env.QFR_MCU_PAD==='1'?1088:1080;
const keyInterval=process.env.QFR_SCENE==='whole'?1:120;

function packet(image,x,y) {
  const jumbo=image.length+8>65535;
  const offset=jumbo?8:0;
  const header=Buffer.alloc(offset+8);
  if (jumbo) {
    header.writeUInt16BE(27);
    header.writeUInt16BE(8,2);
    header.writeUInt32BE(image.length+8,4);
  }
  header.writeUInt16BE(3,offset);
  header.writeUInt16BE(jumbo?0:image.length+8,offset+2);
  header.writeUInt16BE(x,offset+4);
  header.writeUInt16BE(y,offset+6);
  return Buffer.concat([header,image]);
}

test('1920x1080 JPEG '+(keyInterval===1?'full screen':'changing 160x120 region')+' at 60 updates/s',{timeout:duration+30000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-hd-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const originals=new Map();
  function samples(size,x,y) {
    execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','testsrc2=size='+size+':rate=60',
      '-frames:v','18','-threads','2','-q:v','3',path.join(dir,size+'-%02d.jpg')]);
    return Array.from({length:18},(_,i)=>{
      const bytes=fs.readFileSync(path.join(dir,size+'-'+String(i+1).padStart(2,'0')+'.jpg'));
      originals.set(createHash('sha256').update(bytes).digest('hex'),bytes.toString('base64'));
      return packet(bytes,x,y);
    });
  }
  const full=samples('1920x'+encodedHeight,0,0), region=samples('160x120',96,72);
  // Keep an identifiable JPEG exclusively for first-frame and cmd 6
  // refresh replies. Do not count those as scheduled display changes.
  const bootstrap=full.pop();
  const bootstrapBytes=bootstrap.subarray(bootstrap.readUInt16BE(0)===27?16:8).toString('base64');
  let lag=0;
  const {baseUrl,issue,b,state,call,binding}=await setup(t,{automatic:true,publisherNow:()=>Date.now()-lag});
  if (process.env.QFR_REOPEN_MS) b.cfg.maxSessionMs=maxSessionMs;
  const rebind=await call('/devices/'+device+'/rebind',null,null,
    {account_id:'alice',binding_epoch:1,license_pc_hash:binding.deviceId});
  assert.equal(rebind.status,200);
  Object.defineProperty(state,'now',{get:Date.now});
  const {key}=await issue();
  const factory=b.kvmFactory;
  b.kvmFactory=options=>{
    const k=factory(options), connect=k.connect;
    k.connect=async()=>{
      await connect();
      const send=k.relay.sendBinary;
      k.relay.sendBinary=buf=>{
        if(buf.readUInt16BE(0)!==6)return send(buf);
        setImmediate(()=>{if(!k.closed)k._feedBinary(bootstrap);});
        return {status:'SENT_ACCEPTED'};
      };
      k.screenW=1920;k.screenH=1080;
      k._feedBinary(bootstrap);
    };
    return k;
  };
  const metrics={fixture:true,realHost:false,realEncoder:false,interval,fps,keyInterval,encodedHeight,requestedReferences:refs,
    fullFrameBytes:full[0].length,regionBytes:region[0].length,streamBytes:0,streams:0,opens:0,leases:0,
    frames:0,bootstrapFrames:0,regions:0,verifiedRects:0,largestGapMs:0,inputSamples:0,duringRollover:0,reconnects:0,
    stalls:0,simulatedHostRestarts:0,maxSessionMs,nonSuccess:{},endReasons:{},submitted:0};
  const timing=[];
  const client=createClient({baseUrl,apiKey:key,deviceId:device,accountId:'alice',tileReferences:refs,
    onState:ev=>{if(ev.state==='reconnecting')metrics.reconnects++;},
    fetchImpl:async(url,opts)=>{
      const response=await fetch(url,opts);
      if (!response.ok) {
        const tag=url.split('/').pop().split('?')[0]+'-'+response.status;
        metrics.nonSuccess[tag]=(metrics.nonSuccess[tag]||0)+1;
      }
      if(url.endsWith('/control/keepalive'))metrics.leases++;
      if(url.endsWith('/control/connect'))metrics.opens++;
      if(!url.endsWith('/control/stream') || !response.ok)return response;
      metrics.streams++;
      metrics.negotiated=response.headers.get('x-qfr-frame-format') || 'complete';
      return new Response(response.body.pipeThrough(new TransformStream({transform(chunk,out){
        metrics.streamBytes+=chunk.byteLength;
        out.enqueue(chunk);
      }})),{headers:response.headers,status:200});
    }});
  const start=performance.now();
  const opened=await client.openControl();
  metrics.connectMs=performance.now()-start;
  assert.equal(opened.json.channel,'video');
  const node=b.session.nodeId;
  const originalSession=b.session.id;
  let last=null, error=null;
  const watch=(async()=>{
    for await(const frame of client.frames()){
      assert.equal(frame.width,1920);assert.equal(frame.height,1080);
      assert.equal(frame.current,true);assert.equal(frame.complete,true);
      assert.equal(frame.rects[0].w,1920);assert.equal(frame.rects[0].h,1080);
      assert.equal(frame.rects[0].encodedHeight ?? frame.rects[0].h,encodedHeight);
      if(frame.rects.length>1)metrics.regions++;
      else if(frame.rects[0].jpegBase64===bootstrapBytes)metrics.bootstrapFrames++;
      for(const rect of frame.rects){
        if(!originals.has(rect.sha256) || originals.get(rect.sha256)!==rect.jpegBase64)
          throw Error('reconstructed bytes differ from source JPEG');
        metrics.verifiedRects++;
      }
      const now=performance.now();
      if(last!==null)metrics.largestGapMs=Math.max(metrics.largestGapMs,now-last);
      else metrics.firstMs=now-start;
      last=now;metrics.frames++;
    }
  })().catch(e=>{error=e;});
  const phase=performance.now();
  const resources=[];
  function resourceSample(){
    const memory=process.memoryUsage(),cpu=process.cpuUsage();
    const row={elapsedMs:performance.now()-phase,pid:process.pid,
      scope:'actual HD test worker containing Bridge and SDK; not a native host',
      rssBytes:memory.rss,heapUsedBytes:memory.heapUsed,externalBytes:memory.external,
      cpuUserUs:cpu.user,cpuSystemUs:cpu.system};
    resources.push(row);return row;
  }
  resourceSample();
  let attempted=0,timer,finished=false,lastSession;
  function countEnds(session) {
    for (const [code,n] of Object.entries(session?.fastMetrics?.streamEnds || {})) {
      metrics.endReasons[code]=(metrics.endReasons[code]||0)+n;
    }
  }
  function produce(){
    if(finished)return;
    if (b.session!==lastSession) {
      countEnds(lastSession);
      lastSession=b.session;
    }
    const k=b.session?.kvm;
    if(k && !k.closed) k._feedBinary(attempted%keyInterval===0?
      full[(attempted/keyInterval)%full.length]:region[attempted%region.length]);
    timer=setTimeout(produce,Math.max(0,phase+(++attempted)*1000/fps-performance.now()));
  }
  const tick=setInterval(()=>b._tick(),1000);
  const progress=setInterval(()=>console.log(JSON.stringify({elapsed:performance.now()-phase,...metrics,resource:resourceSample()})),60000);
  const drop=setTimeout(()=>b.session?.fastStreamEnd?.('WRITE_FAILED'),Math.min(2500,duration/3));
  // Delay signed status publication after the short-lived ticket expires.
  // A legitimate suspension must recover without waiting for the 30m rollover.
  const faults=[];
  if(restartHost&&duration>=2160000)faults.push(setTimeout(()=>{
    metrics.simulatedHostRestarts++;
    void b._closeSession('simulated-host-process-restart');
  },1920000));
  if (inject) for (const at of [127000,904000,1690000]) {
    if (at+5000>=duration) continue;
    faults.push(setTimeout(()=>{lag=1550;metrics.stalls++;},at));
    faults.push(setTimeout(()=>{lag=0;},at+1450));
  }
  try {
    produce();
    while(performance.now()-phase < duration-interval) {
      if(error)throw error;
      await pause(interval);
      if(!b.session || b.session.state!=='live' || b._sessionDeadlines(b.session).absoluteRemainingMs<2000) {
        metrics.duringRollover++;
      }
      if (b.session) assert.equal(b.session.nodeId,node);
      metrics.submitted++;
      const at=performance.now();
      const reply=await client.input({kind:'move',x:101,y:102});
      assert.equal(reply.status,202,reply.json?.code);
      assert.equal(reply.json.hostAck,false);
      timing.push(performance.now()-at);
      metrics.inputSamples++;
    }
    await pause(Math.max(0,duration-performance.now()+phase));
    if (duration>=maxSessionMs+Math.min(10000,maxSessionMs/2)) {
      assert.notEqual(b.session.id,originalSession);
      assert.equal(b.session.nodeId,node);
      assert.ok(metrics.opens>1);
      if (maxSessionMs===1800000) assert.ok(metrics.leases>=55);
      const lastInput=await client.input({kind:'key',code:66});
      assert.equal(lastInput.status,202);
      assert.equal(lastInput.json.hostAck,false);
      metrics.postRolloverKeyboard=lastInput.status;
    }
  } finally {
    for(const task of faults)clearTimeout(task);
    countEnds(lastSession);
    finished=true;clearTimeout(timer);clearTimeout(drop);clearInterval(progress);clearInterval(tick);
    await client.close();await watch;
  }
  if(error)throw error;
  resourceSample();
  const elapsed=performance.now()-phase;
  timing.sort((a,b)=>a-b);
  const q=p=>timing[Math.ceil(timing.length*p)-1];
  console.log(JSON.stringify({...metrics,attempted,elapsed,fpsReceived:metrics.frames*1000/elapsed,
    scheduledFps:(metrics.frames-metrics.bootstrapFrames)*1000/elapsed,
    Mbps:metrics.streamBytes*8/elapsed/1000,p50Ms:q(.5),p95Ms:q(.95),p99Ms:q(.99),maxMs:q(1),manualClose:b.session===null,resources}));
  assert.equal(metrics.inputSamples,metrics.submitted);
  if (metrics.stalls) {
    assert.ok(metrics.streams>=2+metrics.stalls, 'stalled publisher must trigger an independent fresh subscription');
    assert.ok(metrics.largestGapMs<8000, 'frame flow did not recover within eight seconds');
  }
  assert.equal(metrics.negotiated,refs?'rect-refs-v1':'complete');
  assert.ok(metrics.streams>1 && timing.length>0);
  assert.ok(metrics.frames>metrics.bootstrapFrames);
  assert.ok(metrics.frames-metrics.bootstrapFrames<=attempted);
  if(keyInterval>1)assert.ok(metrics.regions>0);
  else assert.equal(metrics.regions,0);
  assert.equal(b.session,null);
});
