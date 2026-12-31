'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createAsyncSnapshotComposer}=require('../src/snapshot-composite');const {solidJpeg}=require('./helpers.cjs');
const recipe=()=>({seq:1,width:32,height:32,complete:true,rects:[{x:0,y:0,w:32,h:32,jpegBase64:solidJpeg(32,32,[40,70,100]).toString('base64')}]});
test('missing codec returns a real unavailable error without starting a worker',async()=>{
 const composer=createAsyncSnapshotComposer({codecPath:null});
 try{await assert.rejects(composer.compose(recipe()),{code:'SNAPSHOT_CODEC_UNAVAILABLE'});assert.equal(composer.stats().worker,false);}
 finally{composer.dispose();}
});
test('worker initialization failure is honest and restoring its codec permits a successful retry',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-worker-retry-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const target=path.join(dir,'restorable-codec.cjs'),composer=createAsyncSnapshotComposer({codecPath:target});t.after(()=>composer.dispose());
 await assert.rejects(composer.compose(recipe()),{code:'SNAPSHOT_WORKER_UNAVAILABLE'});assert.equal(composer.stats().pending,0);
 fs.writeFileSync(target,'module.exports=require('+JSON.stringify(require.resolve('jpeg-js'))+');\n');
 const result=await composer.compose(recipe());assert.ok(Buffer.isBuffer(result.jpeg));assert.equal(result.width,32);assert.equal(result.seq,1);
});
test('one pending composition is bounded and disconnect rejects work without releasing late pixels',async()=>{
 const composer=createAsyncSnapshotComposer({codecPath:require.resolve('jpeg-js')});
 const pending=composer.compose(recipe());const rejected=assert.rejects(pending,{code:'SNAPSHOT_COMPOSER_CLOSED'});
 await assert.rejects(composer.compose({...recipe(),seq:2}),{code:'SNAPSHOT_COMPOSER_BUSY'});
 assert.equal(composer.stats().pending,1);composer.dispose();await rejected;
 await assert.rejects(composer.compose(recipe()),{code:'SNAPSHOT_COMPOSER_CLOSED'});assert.equal(composer.stats().worker,false);
});
