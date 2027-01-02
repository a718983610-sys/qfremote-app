'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {snapshotResponse}=require('../src/frame-assembler');
const {createFramePlane}=require('../src/frame-plane');
const {createFrameStreamHub}=require('../src/frame-stream');
const {createVideoCompositor,jpegDimensions}=require('../src/video-compositor');
const {solidJpeg,realCodec}=require('./helpers.cjs');

const w=64,h=56;
const jpeg=solidJpeg(w,64,[96,120,218]);

test('logical rectangles describe crop, never stretching the last MCU or admitting an offset overrun',()=>{
    const plane=createFramePlane({screenW:w,screenH:h});
    const received=plane.ingest({x:0,y:0,jpeg,sourceSeq:1});
    assert.equal(received.ok,true);
    assert.equal(received.frame.height,h);
    const rect=received.frame.rects[0];
    assert.equal(rect.h,h);
    assert.equal(rect.encodedHeight,64);
    assert.equal(rect.jpegBase64,jpeg.toString('base64'));
    const next=plane.ingest({x:4,y:48,jpeg:solidJpeg(8,8,[255,0,0]),sourceSeq:2});
    assert.equal(next.frame.complete,true);
    assert.equal(next.frame.rects[0],rect);
    assert.equal(plane.ingest({x:0,y:1,jpeg,sourceSeq:3}).ok,false);
    assert.equal(plane.latest().ok,false);
});

test('compositor crops padded bottom rows before applying logical deltas and publishing',()=>{
    const c=createVideoCompositor({codec:realCodec});
    assert.equal(c.receive({w,h,x:0,y:0,seq:1,jpeg}).kind,'keyframe');
    const decoded=realCodec.decode(jpeg,{useTArray:true,formatAsRGBA:true});
    assert.deepEqual(c.raw().data,Buffer.from(decoded.data.subarray(0,w*h*4)));
    assert.equal(c.receive({w,h,x:0,y:h-8,seq:2,jpeg:solidJpeg(16,8,[10,0,0])}).kind,'delta');
    assert.equal(c.raw().data.length,w*h*4);
    assert.deepEqual(jpegDimensions(c.image().jpeg),{width:w,height:h});
    assert.equal(c.receive({w,h,x:1,y:0,seq:3,jpeg}).reason,'out-of-bounds-tile');
});

test('the full-frame hub preserves encoded geometry and rejects non-MCU overflow and short frames',t=>{
    const hub=createFrameStreamHub({authorize:()=>({ok:true,tier:'pro',entitlementCurrent:true}),revalidateMs:0});
    const opts={sessionId:'s',deviceId:'d',generation:1,token:'test',mode:'stream'};
    assert.ok(hub.open(opts).ok);
    t.after(()=>hub.close('s'));
    const send=bytes=>hub.publish('s',{jpeg:bytes,complete:true,width:w,height:h,frameSeq:1});
    for(const [width,height] of [[w,h-1],[w,h+1],[w,80],[w+1,64]]) {
        assert.equal(send(solidJpeg(width,height,[33,33,33])).accepted,false);
    }
    assert.equal(send(jpeg).accepted,true);
    assert.equal(hub.latest('s',0).height,h);
    assert.equal(hub.latest('s',0).encodedHeight,64);
    const data=snapshotResponse({jpeg,width:w,height:h,frameComplete:true,frameFresh:true,stale:false,sessionGeneration:1});
    assert.equal(data.headers['X-Bridge-Frame-Parameters'],'jpeg-sof0-dqt');
});
