'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');const {chromium}=require('playwright');
test('1080p reference rendering ablation, unchanged JPEG bytes and resolution',{timeout:120000},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-render-'));t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 const sample=(size,n)=>{execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','testsrc2=size='+size+':rate=30',
  '-frames:v',String(n),'-threads','2','-q:v','3',path.join(dir,size+'-%02d.jpg')]);return Array.from({length:n},(_,i)=>fs.readFileSync(path.join(dir,size+'-'+String(i+1).padStart(2,'0')+'.jpg')).toString('base64'));};
 const base=sample('1920x1080',1)[0],tiles=sample('160x120',18);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox','--enable-precise-memory-info']});t.after(()=>browser.close());
 const results=[];
 for(const cached of [false,true]){
  const page=await browser.newPage();await page.setContent('<canvas width="1920" height="1080"></canvas>');
  await page.addScriptTag({path:path.resolve(__dirname,'../../integrations/qfremote-ai/canvas-renderer.js')});
  const cdp=await page.context().newCDPSession(page);await cdp.send('Performance.enable');const before=await cdp.send('Performance.getMetrics');
  const result=await page.evaluate(async({base,tiles,cached})=>{
   const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d',{alpha:false});let decodeMs=0,decodeCalls=0;
   const decode=async text=>{const at=performance.now();const img=await createImageBitmap(new Blob([Uint8Array.from(atob(text),c=>c.charCodeAt(0))],{type:'image/jpeg'}));decodeMs+=performance.now()-at;decodeCalls++;return img;};
   const r=cached?QfrCanvasRenderer.createCanvasRenderer({canvas,decode}):null,rows=[];
   const start=performance.now();
   for(let n=1;n<=180;n++){
    const rects=[{x:0,y:0,w:1920,h:1080,jpegBase64:base},{x:100+n%80,y:80,w:160,h:120,jpegBase64:tiles[n%tiles.length]}];
    const at=performance.now(),priorDecode=decodeMs;
    if(r)await r.submit({seq:n,width:1920,height:1080,current:true,complete:true,rects});
    else{const images=[];for(const rect of rects)images.push(await decode(rect.jpegBase64));
     for(let i=0;i<rects.length;i++){const p=rects[i];ctx.drawImage(images[i],p.x,p.y,p.w,p.h);images[i].close();}
     await new Promise(requestAnimationFrame);
    }
    rows.push({sample:n,decodeMs:decodeMs-priorDecode,submitAndRafMs:performance.now()-at});
   }
   const elapsedMs=performance.now()-start,stats=r?.stats();r?.dispose();return {cached,elapsedMs,decodeCalls,decodeMs,rows,stats};
  },{base,tiles,cached});
  const after=await cdp.send('Performance.getMetrics');
  const val=(m,k)=>m.metrics.find(x=>x.name===k)?.value;
  result.chromiumTaskSeconds=val(after,'TaskDuration')-val(before,'TaskDuration');result.jsHeapUsedBytes=val(after,'JSHeapUsedSize');
  result.simulatedHost=true;result.realChromium=true;result.realNativeClient=false;result.referenceOnly=true;
  results.push(result);await page.close();
 }
 assert.equal(results[0].decodeCalls,360);assert.equal(results[1].decodeCalls,19);
 assert.equal(results[1].stats.painted,180);assert.ok(results[1].stats.decodedBytes<=64*1024*1024);
 if(process.env.QFR_BENCH_OUT)fs.writeFileSync(process.env.QFR_BENCH_OUT,JSON.stringify({kind:'reference-renderer ablation, not deployed-client before/after',results},null,2));
 const quant=v=>{const s=v.sort((a,b)=>a-b);return {n:s.length,p50:s[Math.ceil(s.length*.5)-1],p95:s[Math.ceil(s.length*.95)-1],p99:s[Math.ceil(s.length*.99)-1]};};
 console.log(JSON.stringify(results.map(r=>({...r,rows:undefined,decode:quant(r.rows.map(s=>s.decodeMs)),submitAndRaf:quant(r.rows.map(s=>s.submitAndRafMs))}))));
});
