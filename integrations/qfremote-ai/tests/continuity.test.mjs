import {test} from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {createClient} from '../sdk.js';
import {setup,device} from '../../../server/ext/lea/test/control-fixture.cjs';
import {solidJpeg} from '../../../server/assistbridge/tests/helpers.cjs';

// Real, alternating JPEG pictures; duplicate static packets are not picture FPS.
const pictures=[solidJpeg(100,100,[30,70,110]),solidJpeg(100,100,[170,90,50])];
let pictureIndex=0;
function changingTile(){const jpeg=pictures[pictureIndex++%2],wire=Buffer.alloc(8+jpeg.length);wire.writeUInt16BE(3);wire.writeUInt16BE(wire.length,2);jpeg.copy(wire,8);return wire;}

const duration=Number(process.env.QFR_CONTROL_SOAK_MS)||4000;
const fps=60;
test('API key to loopback video, lease renewal, dropped stream and same-node session rollover',
  {timeout:duration+20000},async t=>{
    const {baseUrl,issue,b,tile,state,link,call,binding}=await setup(t,{automatic:true});
    const rebind=await call('/devices/'+device+'/rebind',null,null,
      {account_id:'alice',binding_epoch:1,license_pc_hash:binding.deviceId});
    assert.equal(rebind.status,200);
    Object.defineProperty(state,'now',{get:Date.now});
    const {key}=await issue();
    const events=[],httpStatuses={},resources=[],sessionChanges=[],inputFailures=[];
    let streamBytes=0,lastGeneration=0;
    const client=createClient({baseUrl,apiKey:key,onState:ev=>events.push(ev.state),fetchImpl:async(url,options)=>{
      const response=await fetch(url,options);
      const kind=url.split('/').at(-1).split('?')[0]+':'+response.status;
      httpStatuses[kind]=(httpStatuses[kind]||0)+1;
      if(!url.endsWith('/control/stream')||!response.ok)return response;
      return new Response(response.body.pipeThrough(new TransformStream({transform(chunk,out){streamBytes+=chunk.byteLength;out.enqueue(chunk);}})),
        {headers:response.headers,status:response.status});
    }});
    let leases=0;
    const lease=link.lease;
    link.lease=async s=>{leases++;return lease(s);};
    if(duration<1800000) b.cfg.maxSessionMs=Math.floor(duration*0.6);
    const start=performance.now();
    const opened=await client.openControl();
    assert.equal(opened.json.channel,'video');
    const connectMs=performance.now()-start;
    assert.match(b.session.tokenId,/^lea_/);
    const firstSession=b.session.id;
    const firstNode=b.session.nodeId;
    let count=0,attempts=0,firstFrameMs=null,largestGapMs=0,lastAt=null;
    let producer,tick,stats,stopping=false,hostRestart;
    const intervals=[];
    const watch=(async()=>{
      for await (const frame of client.frames()) {
        const at=performance.now();
        assert.equal(frame.current,true);
        assert.equal(frame.complete,true);
        if(firstFrameMs===null) firstFrameMs=at-start;
        if(lastAt!==null) largestGapMs=Math.max(largestGapMs,at-lastAt);
        lastAt=at;
        count++;
      }
    })();
    const phase=performance.now();
    function produce(){
      if(stopping) return;
      if(b.session&&b.session.generation!==lastGeneration){lastGeneration=b.session.generation;sessionChanges.push({elapsedMs:performance.now()-phase,generation:lastGeneration});}
      b.session?.kvm?._feedBinary(changingTile());
      producer=setTimeout(produce,Math.max(0,phase+(++attempts)*1000/fps-performance.now()));
    }
    try {
      produce();
      tick=setInterval(()=>b._tick(),duration>=1800000?10000:100);
      stats=setInterval(()=>{
        const memory=process.memoryUsage(),cpu=process.cpuUsage();
        const row={elapsedMs:Math.round(performance.now()-phase),count,leases,largestGapMs,streamBytes,
          rssBytes:memory.rss,heapUsedBytes:memory.heapUsed,cpuUserUs:cpu.user,cpuSystemUs:cpu.system};
        resources.push(row);console.log(JSON.stringify(row));
      },60000);
      if(duration>=2160000)hostRestart=setTimeout(()=>{
        // Simulate host transport/process loss only after the natural 30m
        // absolute rollover, so the test cannot shorten away that boundary.
        void b._closeSession('simulated-host-process-restart');
      },1920000);
      await delay(Math.min(600,duration/5));
      const sendAt=performance.now();
      const firstInput=await client.input({kind:'key',code:65});
      assert.equal(firstInput.status,202,JSON.stringify(firstInput.json));
      intervals.push(performance.now()-sendAt);
      assert.equal((await client.keepalive()).status,200);
      b.session.fastStreamEnd('WRITE_FAILED');
      while (performance.now()-phase<duration-12000) {
        await delay(10000);
        // Use an inert pointer motion only on the simulated host. Avoid
        // placing inputs across an intentional disconnect boundary.
        if (!b.session || b.session.state!=='live' || b._sessionDeadlines(b.session).absoluteRemainingMs<2000) continue;
        const probe=performance.now();
        const response=await client.input({kind:'move',x:3,y:5});
        assert.equal(response.json.hostAck,false,'picture echo never becomes host execution evidence on this fixture');
        if(response.status!==202)inputFailures.push({elapsedMs:performance.now()-phase,status:response.status,code:response.json?.code});
        intervals.push(performance.now()-probe);
      }
      await delay(Math.max(1,duration-(performance.now()-phase)));
      assert.ok(b.session);
      assert.equal(b.session.nodeId,firstNode);
      assert.notEqual(b.session.id,firstSession);
      const second=performance.now();
      assert.equal((await client.input({kind:'key',code:66})).status,202);
      intervals.push(performance.now()-second);
      assert.ok(events.filter(v=>v==='reconnecting').length>=2);
      assert.ok(count>=duration*fps/1000*0.68,JSON.stringify({count,attempts,firstFrameMs,largestGapMs,leases,events}));
    } finally {
      stopping=true;
      clearTimeout(producer);
      clearInterval(tick);
      clearInterval(stats);
      clearTimeout(hostRestart);
      await client.close();
      await watch;
    }
    const elapsedMs=performance.now()-phase;
    assert.equal(b.session,null);
    const sorted=[...intervals].sort((a,b)=>a-b);
    const q=p=>sorted[Math.ceil(sorted.length*p)-1];
    console.log(JSON.stringify({fixture:true,automaticGrant:true,actualHost:false,nativeVideo:false,duration,elapsedMs,fps:count*1000/elapsedMs,
      count,leases,connectMs,firstFrameMs,largestGapMs,transportAcceptedMs:intervals,
      samples:intervals.length,p50:q(.5),p95:q(.95),p99:q(.99),maxMs:q(1),
      reconnects:events.filter(v=>v==='reconnecting').length,manualClose:true,streamBytes,httpStatuses,resources,sessionChanges,inputFailures}));
    assert.deepEqual(inputFailures,[],'all distinct input probes must succeed; ambiguous outcomes were never replayed');
});
