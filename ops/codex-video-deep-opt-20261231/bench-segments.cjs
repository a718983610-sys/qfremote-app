'use strict';
// Simulated host, actual loopback API/bridge/SDK, actual Chromium JPEG decode
// and canvas presentation. The same candidate reference renderer is held
// fixed for both server trees. This is NOT old-vs-new native app evidence.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process'),{createHash}=require('node:crypto'),{setTimeout:delay}=require('node:timers/promises');
const {chromium}=require('playwright');
const tree=process.env.QFR_TARGET_TREE||path.resolve(__dirname,'../..'),out=process.env.QFR_BENCH_OUT;
const {setup,device}=require(path.join(tree,'server/ext/lea/test/control-fixture.cjs'));
const {createClient}=require(path.join(tree,'integrations/qfremote-ai/sdk.js'));
const count=Number(process.env.QFR_BENCH_N)||30;
function packet(jpeg){const jumbo=jpeg.length+8>65535,offset=jumbo?8:0,p=Buffer.alloc(offset+8+jpeg.length);
 if(jumbo){p.writeUInt16BE(27);p.writeUInt16BE(8,2);p.writeUInt32BE(jpeg.length+8,4);}p.writeUInt16BE(3,offset);p.writeUInt16BE(jumbo?0:jpeg.length+8,offset+2);jpeg.copy(p,offset+8);return p;}
const q=values=>{const s=[...values].sort((a,b)=>a-b);const at=p=>s[Math.max(0,Math.ceil(s.length*p)-1)];return {n:s.length,p50:at(.5),p95:at(.95),p99:at(.99),max:at(1)};};
test('segmented synthetic input to real Chromium presentation',{timeout:180000},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-segments-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','testsrc2=size=320x180:rate=30','-frames:v','24','-threads','2','-q:v','3',path.join(dir,'%02d.jpg')]);
 const samples=Array.from({length:24},(_,i)=>{const jpeg=fs.readFileSync(path.join(dir,String(i+1).padStart(2,'0')+'.jpg'));return {jpeg,packet:packet(jpeg),hash:createHash('sha256').update(jpeg).digest('hex')};});
 const {baseUrl,issue,b,state,call,binding}=await setup(t,{automatic:true});
 assert.equal((await call('/devices/'+device+'/rebind',null,null,{account_id:'alice',binding_epoch:1,license_pc_hash:binding.deviceId})).status,200);
 Object.defineProperty(state,'now',{get:Date.now});const {key}=await issue();
 const factory=b.kvmFactory;let active=null,index=0,streamBytes=0;
 b.kvmFactory=options=>{const k=factory(options),connect=k.connect;k.connect=async()=>{
  await connect();k.screenW=320;k.screenH=180;const send=k.relay.sendBinary;
  k.relay.sendBinary=buf=>{
   if(buf.readUInt16BE(0)===6){setImmediate(()=>{if(!k.closed)k._feedBinary(samples[0].packet);});return {status:'SENT_ACCEPTED'};}
   if(active&&!active.scheduled&&[1,2].includes(buf.readUInt16BE(0))){
    const work=active;work.scheduled=true;work.hostReceive=performance.now();
    setTimeout(()=>{if(k.closed)return;work.capture=performance.now();const picture=samples[(++index%23)+1];work.hash=picture.hash;
      work.ingress=performance.now();k._feedBinary(picture.packet);work.ingestDone=performance.now();},17);
   }
   return send(buf);
  };k._feedBinary(samples[0].packet);
 };return k;};
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});t.after(()=>browser.close());
 const page=await browser.newPage();await page.setContent('<canvas id="screen"></canvas>');await page.addScriptTag({path:path.resolve(__dirname,'../../integrations/qfremote-ai/canvas-renderer.js')});
 await page.evaluate(()=>{window.renderer=QfrCanvasRenderer.createCanvasRenderer({canvas:document.querySelector('canvas')});});
 const events=[],client=createClient({baseUrl,apiKey:key,onState:e=>events.push({at:performance.now(),state:e.state}),fetchImpl:async(url,opts)=>{
  const r=await fetch(url,opts);if(!url.endsWith('/control/stream')||!r.ok)return r;
  return new Response(r.body.pipeThrough(new TransformStream({transform(bytes,c){streamBytes+=bytes.byteLength;c.enqueue(bytes);}})),{status:r.status,headers:r.headers});
 }});t.after(()=>client.close());
 const rows=[],connection=[],hot=[],first=[],recover=[];
 // New controller IDs, same loopback services and browser: no native launch claim.
 for(let i=0;i<12;i++){
  const start=performance.now();await client.connect();await client.openControl({channel:'video'});connection.push(performance.now()-start);
  const frames=client.frames();const frame=(await frames.next()).value;await page.evaluate(async f=>{renderer.reset();await renderer.submit(f);},frame);first.push(performance.now()-start);
  const warm=performance.now();await client.openControl({channel:'video'});hot.push(performance.now()-warm);
  await client.close();await frames.return();
 }
 await client.connect();await client.openControl({channel:'video'});
 let framesSeen=0,watchError=null;
 const watch=(async()=>{for await(const frame of client.frames()){
  framesSeen++;const work=active;if(!work||!work.hash||frame.rects?.[0]?.sha256!==work.hash||work.arrival)continue;
  work.arrival=performance.now();const at=performance.now();await page.evaluate(async f=>{await renderer.submit(f);},frame);
  work.presented=performance.now();work.browserHandoffMs=work.presented-at;work.resolve?.();
 }})().catch(e=>{watchError=e;active?.reject?.(e);});
 const memoryStart=process.memoryUsage(),cpuStart=process.cpuUsage();
 for(const kind of ['mouse-small','key','wheel','drag','window-switch-simulated'])for(let i=0;i<count;i++){
  if(watchError)throw watchError;
  const work=active={kind,sample:i,start:performance.now()};
  const painted=new Promise((resolve,reject)=>{work.resolve=resolve;work.reject=reject;});const timer=setTimeout(()=>work.reject(new Error('no corresponding picture')),5000);
  const point={x:30+i%8,y:40,screenW:320,screenH:180};let response;
  try{
   if(kind==='mouse-small')response=await client.input({kind:'move',...point});
   else if(kind==='wheel')response=await client.input({kind:'wheel',deltaY:120,...point});
   else if(kind==='drag'){
    assert.equal((await client.input({kind:'down',...point})).status,202);
    assert.equal((await client.input({kind:'move',...point,x:40+i%8})).status,202);response=await client.input({kind:'up',...point});
   }else response=await client.input({kind:'key',code:kind==='key'?65:9});
   work.response=performance.now();assert.equal(response.status,202,JSON.stringify(response.json));assert.equal(response.json.hostAck,false);
   await painted;
   rows.push({kind,sample:i,inputResponseMs:work.response-work.start,simulatedHostDispatchMs:work.hostReceive-work.start,
    simulatedCaptureWaitMs:work.capture-work.hostReceive,preencodedSource:true,sourceEncoderMs:null,
    tileParsePlaneMs:work.ingestDone-work.ingress,wireSdkMs:work.arrival-work.ingress,
    browserHandoffAndPaintMs:work.browserHandoffMs,inputToPresentedMs:work.presented-work.start});
  }finally{clearTimeout(timer);active=null;}
 }
 // Count real duplicate packets and bytes, never call them new visible FPS.
 const staticStart=performance.now(),beforeFrames=framesSeen,beforeBytes=streamBytes;
 for(let i=0;i<60;i++){b.session.kvm._feedBinary(samples[0].packet);await delay(17);}
 const staticResult={elapsedMs:performance.now()-staticStart,protocolFrames:framesSeen-beforeFrames,streamBytes:streamBytes-beforeBytes};
 for(let i=0;i<12;i++){
  const start=performance.now(),before=framesSeen;b.session.fastStreamEnd('WRITE_FAILED');
  const limit=performance.now()+5000;while(framesSeen===before&&performance.now()<limit)await delay(5);
  assert.ok(framesSeen>before,'reconnect must deliver the retained original-device picture');recover.push(performance.now()-start);
 }
 const memoryEnd=process.memoryUsage(),cpu=process.cpuUsage(cpuStart);await client.close();await watch;
 const groups=Object.fromEntries([...new Set(rows.map(r=>r.kind))].map(k=>[k,Object.fromEntries(
  ['inputResponseMs','simulatedHostDispatchMs','simulatedCaptureWaitMs','tileParsePlaneMs','wireSdkMs','browserHandoffAndPaintMs','inputToPresentedMs'].map(field=>[field,q(rows.filter(r=>r.kind===k).map(r=>r[field]))]))]));
 const result={tree,simulatedHost:true,actualHost:false,realChromium:true,nativeClient:false,source:'pre-encoded FFmpeg testsrc2 JPEG q=3, unchanged for both trees',
  renderer:'candidate reference renderer held fixed; browser automation handoff is INCLUDED in presented latency',windowManager:false,
  connectionColdNewId:q(connection),connectionWarmReuse:q(hot),firstPresented:q(first),reconnect:q(recover),
  rawConnectionMs:connection,rawWarmMs:hot,rawFirstPresentedMs:first,rawReconnectMs:recover,staticResult,groups,rows,streamBytes,
  memoryStart,memoryEnd,cpu,events};if(out)fs.writeFileSync(out,JSON.stringify(result,null,2));
 console.log(JSON.stringify({summary:true,...result,rows:undefined,events:undefined}));
});
