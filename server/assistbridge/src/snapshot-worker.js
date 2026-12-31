'use strict';
const {parentPort,workerData}=require('node:worker_threads');
const {createSnapshotComposer}=require('./snapshot-composite');
const composer=createSnapshotComposer({codec:require(workerData.codecPath),maxDecodedBytes:workerData.maxDecodedBytes});
parentPort.on('message',({id,frame})=>{
  try{parentPort.postMessage({id,ok:true,image:composer.compose(frame)});}
  catch(error){parentPort.postMessage({id,ok:false,code:error.code||'SNAPSHOT_COMPOSE_FAILED',message:String(error.message||'Snapshot composition failed').slice(0,120)});}
});
