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

function jpeg(w,h) {
    const sof=Buffer.alloc(19);sof.writeUInt16BE(0xffc0,0);sof.writeUInt16BE(17,2);
    sof[4]=8;sof.writeUInt16BE(h,5);sof.writeUInt16BE(w,7);sof[9]=3;
    return Buffer.concat([Buffer.from([255,216]),sof,Buffer.from([255,217])]);
}
function feed(k,w,h,x=0,y=0) {
    const b=jpeg(w,h),m=Buffer.alloc(8+b.length);
    m.writeUInt16BE(3,0);m.writeUInt16BE(m.length,2);m.writeUInt16BE(x,4);m.writeUInt16BE(y,6);b.copy(m,8);k._feedBinary(m);
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const duration=Number(process.env.QFR_SOAK_MS)||2000;
test('loopback HTTP continuous frame fixture, normal and Pro revocation', {timeout:Math.max(80000,duration+20000)}, async()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-video-soak-'));
    const bridge=new Bridge({tokensPath:path.join(dir,'tokens.json'),auditDir:path.join(dir,'audit'),outboxPath:path.join(dir,'out'),acksPath:path.join(dir,'acks'),coolingPath:path.join(dir,'cooling'),entitlementSecret:SECRET});
    const issued=TokenStore.generate('assistant',{boundNodeId:NODE,expiresAt:Date.now()+3600000});bridge.tokens.add(issued.record);
    const kvm=new KvmSession({nodeid:NODE}); kvm.screenW=100;kvm.screenH=100;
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
        feed(kvm,100,100);
        const normalFrame=await request('/frame/latest',ordinary);assert.equal(normalFrame.status,200);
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
        let count=0,first=null,lastSeq=0,buffer='',terminal=false;
        const read=(async()=>{
            while(true){
                const {done,value}=await reader.read();if(done) break;
                buffer+=decoder.decode(value,{stream:true});
                let i;while((i=buffer.indexOf('\n'))>=0){
                    const data=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);
                    if(data.type==='frame'){assert.ok(data.frame.seq>lastSeq);lastSeq=data.frame.seq;count++;if(first===null)first=performance.now()-proStart;}
                    if(data.type==='end')terminal=true;
                }
            }
        })();
        const ackStart=performance.now();
        const op=await request('/fast/input',pro,{opId:'pro1',kind:'click',x:2,y:2});assert.equal(op.status,200);
        assert.equal((await op.json()).hostReceipt,true);
        const proAck=performance.now()-ackStart;
        const runStart=performance.now();
        producer=setInterval(()=>feed(kvm,100,100),100);
        await sleep(duration);
        clearInterval(producer);producer=null;
        const actual=performance.now()-runStart;
        const metricsRes=await request('/fast/metrics',pro);assert.equal(metricsRes.status,200);
        const metrics=await metricsRes.json();
        assert.equal(terminal,false,'stream must stay connected for the whole local soak');
        assert.equal(metrics.stream.unexpectedEnds,0,'healthy soak must have zero unexpected ends');
        assert.equal(metrics.authority.drops,0,'healthy soak must have zero authority drops');
        assert.equal(metrics.stream.ends.FAST_LANE_REVOKED||0,0);
        assert.ok(metrics.stream.firstFrameMs.samples>=1);
        assert.ok(metrics.stream.intervalMs.samples>=1);
        assert.ok(metrics.stream.intervalMs.meanMs>=0 && metrics.stream.intervalMs.jitterMs>=0);
        valid=false;
        feed(kvm,100,100);
        await read;
        assert.ok(terminal);assert.ok(count>=Math.floor(duration/100)*0.8);
        assert.equal((await request('/fast/open',pro,{channel:'video'})).status,403);
        const recoveryStart=performance.now();
        valid=true;
        // Reopening after actual revocation requires a current ticket,
        // even if the pinned stream crossed its original ticket deadline.
        const renewed={...ordinary,'x-qfr-entitlement':mintTicket(claimFromProState({permanent:true},Date.now(),{account:'acct',deviceId:'dev',keyId:'key1',ttlMs:120000}),SECRET)};
        if (duration>=120000) assert.equal((await request('/fast/open',pro,{channel:'video'})).status,403);
        assert.equal((await request('/fast/open',renewed,{channel:'video'})).status,200);
        assert.equal((await request('/fast/close',renewed,{})).status,200);
        const recovery=performance.now()-recoveryStart;
        console.log(JSON.stringify({fixture:true,ordinary:{feedbackMs:normalFeedback,firstFrameMs:normalFirst,inputReceiptMs:normalAck},pro:{feedbackMs:proFeedback,firstFrameMs:first,inputReceiptMs:proAck,authorityRecoveryMs:recovery,continuousMs:actual,frames:count,metrics},expiredOrRevoked:'403, stream ended',actualHost:false,nativeVideo:false}));
    } finally {
        if(producer)clearInterval(producer);
        if(bridge.session.fastAuthorityTimer)clearInterval(bridge.session.fastAuthorityTimer);
        srv.closeAllConnections(); await new Promise(r=>srv.close(r));
        fs.rmSync(dir,{recursive:true,force:true});
    }
});
