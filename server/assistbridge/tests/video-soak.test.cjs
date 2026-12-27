'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const http=require('node:http');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {Bridge}=require('../src/bridge');
const {TokenStore}=require('../src/tokens');
const {KvmSession}=require('../src/kvm');
const {claimFromProState,mintTicket}=require('../src/fast-lane-gate');
const NODE='node//TESTNODE12345678', SECRET='fixture-secret-not-production';

// Optional payload padding reproduces the field's large single frames
// (~300 KB) so the soak measures real encode/base64/backpressure cost, not a
// 400-byte toy tile.
const SOAK_PAD_BYTES=Number(process.env.QFR_SOAK_PAD_BYTES)||0;
function jpeg(w,h) {
    const sof=Buffer.alloc(19);sof.writeUInt16BE(0xffc0,0);sof.writeUInt16BE(17,2);
    sof[4]=8;sof.writeUInt16BE(h,5);sof.writeUInt16BE(w,7);sof[9]=3;
    const parts=[Buffer.from([255,216]),sof];
    if(SOAK_PAD_BYTES>0){
        const pad=Buffer.alloc(SOAK_PAD_BYTES);
        for(let i=0;i<pad.length;i++)pad[i]=(i*31+7)&0xff;
        parts.push(pad);
    }
    parts.push(Buffer.from([255,217]));
    return Buffer.concat(parts);
}
function feed(k,w,h,x=0,y=0) {
    const b=jpeg(w,h),m=Buffer.alloc(8+b.length);
    // A real 300 KB tile exceeds the 16-bit command size, so MeshCentral wraps
    // it in cmd 27 (jumbo). Send the same real wire shape instead of a size
    // that no device can produce.
    if(m.length>65000){
        m.writeUInt16BE(3,0);m.writeUInt16BE(m.length&0xffff,2);m.writeUInt16BE(x,4);m.writeUInt16BE(y,6);b.copy(m,8);
        const outer=Buffer.alloc(8+m.length);
        outer.writeUInt16BE(27,0);outer.writeUInt16BE(8,2);
        outer[4]=0;outer[5]=(m.length>>16)&0xff;outer[6]=(m.length>>8)&0xff;outer[7]=m.length&0xff;
        m.copy(outer,8);k._feedBinary(outer);return;
    }
    m.writeUInt16BE(3,0);m.writeUInt16BE(m.length,2);m.writeUInt16BE(x,4);m.writeUInt16BE(y,6);b.copy(m,8);k._feedBinary(m);
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// The soak duration is caller-controlled (QFR_SOAK_MS=600000 means ten
// minutes). The per-test timeout must follow it, otherwise the run is cut at
// the old fixed 80 s and a healthy stream is reported as a failure.
const SOAK_MS=Number(process.env.QFR_SOAK_MS)||2000;
// The field device produced ~7.2 fps of large frames. Feeding padded
// 1920x1088 full frames here reproduces that geometry and size.
const SOAK_FRAME=process.env.QFR_SOAK_FRAME==='1088';
const SOAK_INTERVAL_MS=Number(process.env.QFR_SOAK_FRAME_MS)||100;
test('loopback HTTP continuous frame fixture, normal and Pro revocation', {timeout:SOAK_MS+40000}, async()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-video-soak-'));
    const bridge=new Bridge({tokensPath:path.join(dir,'tokens.json'),auditDir:path.join(dir,'audit'),outboxPath:path.join(dir,'out'),acksPath:path.join(dir,'acks'),coolingPath:path.join(dir,'cooling'),entitlementSecret:SECRET});
    const issued=TokenStore.generate('assistant',{boundNodeId:NODE,expiresAt:Date.now()+3600000});bridge.tokens.add(issued.record);
    const kvm=new KvmSession({nodeid:NODE}); kvm.screenW=SOAK_FRAME?1920:100;kvm.screenH=SOAK_FRAME?1080:100;
    // Every frame fed in this test must match the KVM's own screen geometry;
    // a mismatched 100x100 tile against a 1920x1080 screen is a strip and is
    // refused by design, which would test the refuse path instead of the soak.
    const feedW=SOAK_FRAME?1920:100, feedH=SOAK_FRAME?1088:100;
    bridge.session={id:'s',tokenId:issued.record.id,nodeId:NODE,state:'live',kvm};
    let valid=true;
    bridge.fastAuthority=({account,deviceId,nodeId})=>valid && account==='acct' && deviceId==='dev' && nodeId===NODE;
    bridge._requestSharedRefresh=async()=>({ok:false}); // no external network.
    bridge.hostReceiptFor=op=>({status:'executed',host:true,accepted:true,opId:op.opId});
    bridge.fastSendInput=async()=>({transport:'FIXTURE'});
    const srv=http.createServer((req,res)=>bridge._handle(req,res));
    await new Promise(r=>srv.listen(0,'127.0.0.1',r));
    const base='http://127.0.0.1:'+srv.address().port+'/session/s';
    const ordinary={authorization:'Bearer '+issued.plaintext};
    const pro={...ordinary,'x-qfr-entitlement':mintTicket(claimFromProState({permanent:true},Date.now(),{account:'acct',deviceId:'dev',keyId:'key1',ttlMs:120000}),SECRET)};
    const request=(suffix,headers,body)=>fetch(base+suffix,{headers:{...headers,...(body?{'content-type':'application/json'}:{})},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    let producer;
    try {
        const start=performance.now();
        const denied=await request('/fast/stream',ordinary);assert.equal(denied.status,403);
        const normalFeedback=performance.now()-start;
        feed(kvm,feedW,feedH);
        const normalFrame=await request('/frame/latest',ordinary);
        assert.equal(normalFrame.status,200,'ordinary latest frame must be a complete current frame');
        const normalFirst=performance.now()-start;
        const normalInputStart=performance.now();
        const normalInput=await request('/ai/op',ordinary,{opId:'ordinary',kind:'click',x:2,y:2});assert.equal(normalInput.status,200);
        const normalAck=performance.now()-normalInputStart;
        const proStart=performance.now();
        const opened=await request('/fast/open',pro,{channel:'video'});assert.equal(opened.status,200);
        const proFeedback=performance.now()-proStart;
        const stream=await request('/fast/stream',pro);
        assert.equal(stream.status,200);
        const reader=stream.body.getReader(),decoder=new TextDecoder();
        let count=0,first=null,lastSeq=0,buffer='',terminal=false,endCode=null;
        const read=(async()=>{
            while(true){
                const {done,value}=await reader.read();if(done) break;
                buffer+=decoder.decode(value,{stream:true});
                let i;while((i=buffer.indexOf('\n'))>=0){
                    const data=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);
                    if(data.type==='frame'){assert.ok(data.frame.seq>lastSeq);lastSeq=data.frame.seq;count++;if(first===null)first=performance.now()-proStart;}
                    if(data.type==='end'){terminal=true;endCode=data.code||null;}
                }
            }
        })();
        const ackStart=performance.now();
        const op=await request('/fast/input',pro,{opId:'pro1',kind:'click',x:2,y:2});assert.equal(op.status,200);
        assert.equal((await op.json()).hostReceipt,true);
        const proAck=performance.now()-ackStart;
        const duration=Number(process.env.QFR_SOAK_MS)||2000;
        const runStart=performance.now();
        producer=setInterval(()=>feed(kvm,feedW,feedH),SOAK_INTERVAL_MS);
        await sleep(duration);
        clearInterval(producer);producer=null;
        const actual=performance.now()-runStart;
        const metricsRes=await request('/fast/metrics',pro);assert.equal(metricsRes.status,200);
        const metrics=await metricsRes.json();
        assert.equal(terminal,false,'stream must stay connected for the whole local soak; ended with code '+endCode);
        assert.equal(metrics.stream.unexpectedEnds,0,'healthy soak must have zero unexpected ends');
        assert.equal(metrics.authority.drops,0,'healthy soak must have zero authority drops');
        assert.equal(metrics.stream.ends.FAST_LANE_REVOKED||0,0);
        assert.ok(metrics.stream.firstFrameMs.samples>=1);
        assert.ok(metrics.stream.intervalMs.samples>=1);
        assert.ok(metrics.stream.intervalMs.meanMs>=0 && metrics.stream.intervalMs.jitterMs>=0);
        valid=false;
        feed(kvm,100,100);
        await read;
        // 5% drop allowance (default pacing and periodic keyframes may skip a
        // delta) — the stream must not silently starve or stop.
        assert.ok(terminal);assert.ok(count>=Math.floor(duration/SOAK_INTERVAL_MS)*0.95,
            'delivered '+count+' frames for a produced rate of one per '+SOAK_INTERVAL_MS+'ms');
        assert.equal((await request('/fast/open',pro,{channel:'video'})).status,403);
        const recoveryStart=performance.now();
        valid=true;
        assert.equal((await request('/fast/open',pro,{channel:'video'})).status,200);
        assert.equal((await request('/fast/close',pro,{})).status,200);
        const recovery=performance.now()-recoveryStart;
        console.log(JSON.stringify({fixture:true,ordinary:{feedbackMs:normalFeedback,firstFrameMs:normalFirst,inputReceiptMs:normalAck},pro:{feedbackMs:proFeedback,firstFrameMs:first,inputReceiptMs:proAck,authorityRecoveryMs:recovery,continuousMs:actual,frames:count,metrics},expiredOrRevoked:'403, stream ended',actualHost:false,nativeVideo:false}));
    } finally {
        if(producer)clearInterval(producer);
        if(bridge.session.fastAuthorityTimer)clearInterval(bridge.session.fastAuthorityTimer);
        srv.closeAllConnections(); await new Promise(r=>srv.close(r));
        fs.rmSync(dir,{recursive:true,force:true});
    }
});
