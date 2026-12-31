'use strict';
const {createHash}=require('node:crypto');

// Decode only on a snapshot request. The video forwarding path keeps the
// original JPEG bytes. Cached decoded tiles are session-local and bounded.
function createSnapshotComposer({codec,maxDecodedBytes=32*1024*1024}={}) {
  const cache=new Map();let bytes=0,last=null,disposed=false;
  function clear(){cache.clear();bytes=0;last=null;}
  function compose(frame) {
    if(disposed)throw Object.assign(new Error('snapshot composer closed'),{code:'SNAPSHOT_COMPOSER_CLOSED'});
    if(!codec?.decode||!codec?.encode)throw Object.assign(new Error('JPEG snapshot codec unavailable'),{code:'SNAPSHOT_CODEC_UNAVAILABLE'});
    if(last?.seq===frame.seq&&last.width===frame.width&&last.height===frame.height)return last;
    const {width,height}=frame;
    if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||width*height>4096*2160||
      !Array.isArray(frame.rects)||!frame.rects.length||frame.rects.length>512||frame.complete!==true)throw new Error('invalid snapshot recipe');
    const raster=Buffer.alloc(width*height*4);
    for(const rect of frame.rects){
      const {x,y,w,h,jpegBase64}=rect;
      if(![x,y,w,h].every(Number.isSafeInteger)||x<0||y<0||w<1||h<1||x+w>width||y+h>height||
        typeof jpegBase64!=='string'||jpegBase64.length>24*1024*1024)throw new Error('invalid snapshot rectangle');
      const key=jpegBase64;
      let image=cache.get(key);
      if(!image){
        image=codec.decode(Buffer.from(jpegBase64,'base64'),{useTArray:true,formatAsRGBA:true,tolerantDecoding:false,
          maxResolutionInMP:9,maxMemoryUsageInMB:128});
        const weight=image.data?.length+key.length*2;
        if(weight<=maxDecodedBytes){
          while((bytes+weight>maxDecodedBytes||cache.size>=512)&&cache.size){const [old,value]=cache.entries().next().value;cache.delete(old);bytes-=value.weight;}
          cache.set(key,{image,weight});bytes+=weight;
        }
      }else image=image.image;
      if(image?.width!==w||image.height!==(rect.encodedHeight??h)||image.height<h||
        !(image.data instanceof Uint8Array)||image.data.length!==image.width*image.height*4)throw new Error('snapshot decode mismatch');
      for(let row=0;row<h;row++)raster.set(image.data.subarray(row*w*4,(row+1)*w*4),((y+row)*width+x)*4);
    }
    // Same full resolution; quality is fixed at the highest supported
    // compositor setting. It is never reduced to inflate throughput.
    const jpeg=Buffer.from(codec.encode({width,height,data:raster},95).data);
    if(!jpeg.length)throw new Error('snapshot encode failed');
    last={seq:frame.seq,width,height,jpeg,hash:createHash('sha256').update(jpeg).digest('hex')};
    return last;
  }
  return {compose,clear,dispose(){clear();disposed=true;},stats:()=>({decodedBytes:bytes,decodedTiles:cache.size})};
}

function snapshotCodecPath(){
  try{return require.resolve('../deps/node_modules/jpeg-js');}
  catch{try{return require.resolve('jpeg-js');}catch{return null;}}
}

// CPU-bound JPEG work must not monopolize the control/receipt event loop.
// One session-local worker, one outstanding job, bounded decoded cache;
// worker loss is an honest retryable error, never permission revocation.
function createAsyncSnapshotComposer({codecPath,maxDecodedBytes}={}){
  const {Worker}=require('node:worker_threads');
  const {join}=require('node:path');
  let worker=null,pending=null,disposed=false,sequence=0,last=null;
  const failure=(code,message)=>Object.assign(new Error(message),{code});
  function reset(error,source){
    if(worker!==source)return;
    worker=null;last=null;
    if(pending){const job=pending;pending=null;job.reject(error);}
  }
  function start(){
    if(worker)return worker;
    const resolved=codecPath===undefined?snapshotCodecPath():codecPath;
    if(!resolved)throw failure('SNAPSHOT_CODEC_UNAVAILABLE','JPEG snapshot codec unavailable');
    let source;
    try{source=new Worker(join(__dirname,'snapshot-worker.js'),{workerData:{codecPath:resolved,maxDecodedBytes},resourceLimits:{maxOldGenerationSizeMb:256}});}
    catch{throw failure('SNAPSHOT_WORKER_UNAVAILABLE','Snapshot worker unavailable');}
    worker=source;
    source.on('message',reply=>{
      if(source!==worker||!pending||reply.id!==pending.id)return;
      const job=pending;pending=null;
      if(reply.ok){last={...reply.image,jpeg:Buffer.from(reply.image.jpeg)};job.resolve(last);}
      else job.reject(failure(reply.code||'SNAPSHOT_COMPOSE_FAILED',reply.message||'Snapshot composition failed'));
    });
    source.on('error',()=>reset(failure('SNAPSHOT_WORKER_UNAVAILABLE','Snapshot worker unavailable'),source));
    source.on('exit',()=>reset(failure('SNAPSHOT_WORKER_UNAVAILABLE','Snapshot worker stopped'),source));
    return source;
  }
  return {
    async compose(frame){
      if(disposed)throw failure('SNAPSHOT_COMPOSER_CLOSED','Snapshot composer closed');
      if(last?.seq===frame.seq&&last.width===frame.width&&last.height===frame.height)return last;
      if(pending)throw failure('SNAPSHOT_COMPOSER_BUSY','Snapshot composition already pending');
      const source=start();
      return new Promise((resolve,reject)=>{
        pending={id:++sequence,resolve,reject};
        try{source.postMessage({id:sequence,frame});}
        catch{reset(failure('SNAPSHOT_WORKER_UNAVAILABLE','Snapshot request could not be sent'),source);void source.terminate().catch(()=>{});}
      });
    },
    dispose(){
      if(disposed)return;disposed=true;
      const source=worker;worker=null;last=null;
      if(pending){const job=pending;pending=null;job.reject(failure('SNAPSHOT_COMPOSER_CLOSED','Snapshot composer closed'));}
      if(source)void source.terminate().catch(()=>{});
    },
    stats:()=>({worker:!!worker,pending:pending?1:0,disposed}),
  };
}

async function snapshotFromPlane(sess,snapshot){
  if(snapshot.frameComplete===true)return snapshot;
  const current=sess.framePlane?.latest();
  if(!current?.ok)return snapshot;
  const frame=current.frame;
  const composer=sess.snapshotComposer||(sess.snapshotComposer=createAsyncSnapshotComposer());
  const image=await composer.compose(frame);
  return {...snapshot,...image,frameComplete:true,frameFresh:frame.frameFresh!==false,stale:frame.frameFresh===false,
    frameAgeMs:frame.frameAgeMs??0,capturedAt:frame.at,encodingSource:'bridge-composite',composed:true};
}
module.exports={createSnapshotComposer,createAsyncSnapshotComposer,snapshotFromPlane};
