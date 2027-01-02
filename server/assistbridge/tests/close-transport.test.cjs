'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {KvmSession,InputChannel,MODIFIER_VKS} = require('../src/kvm');

function fixture() {
    const kvm = new KvmSession({nodeid:'node//close-test',creds:{}});
    const sent=[];
    kvm.input=new InputChannel(async buf=>{sent.push(buf);return {status:'SENT_ACCEPTED'};});
    for (const name of ['relay','ctrl']) {
        const socket=new EventEmitter();
        socket.destroy=()=>{socket.destroyed=true;socket.emit('close');};
        kvm[name]={socket,closes:0,close(){this.closes++;},sendText(){}};
    }
    return {kvm,sent};
}

test('an abandoned opening fences both channels synchronously without emitting unsolicited key-ups', async () => {
    const {kvm,sent}=fixture();
    const close=kvm.close();
    assert.equal(kvm.input._inputClosed,true);
    assert.equal(kvm.relay.closes,1);
    assert.equal(kvm.ctrl.closes,1);
    assert.equal(sent.length,0);
    let resolved=false;
    close.then(()=>{resolved=true;});
    kvm.ctrl.socket.destroy();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(resolved,false,'the second transport remains open');
    kvm.relay.socket.destroy();
    await close;
    assert.equal(kvm.isTransportDestroyed(),true);
    assert.equal(kvm.ctrl.socket.listenerCount('close')+kvm.relay.socket.listenerCount('close'),0);
});

test('a used channel completes a single modifier sweep before sealing input, even on two close calls', async () => {
    const {kvm,sent}=fixture();
    await kvm.input._emit('key',kvm.input.enc.key(0,17));
    const first=kvm.close(), second=kvm.close();
    setImmediate(()=>{kvm.ctrl.socket.destroy();kvm.relay.socket.destroy();});
    await Promise.all([first,second]);
    assert.equal(kvm.relay.closes,1);
    assert.equal(kvm.ctrl.closes,1);
    assert.equal(sent.length,MODIFIER_VKS.length+1);
    assert.equal(kvm.inputCloseStats.releaseResults.length,MODIFIER_VKS.length);
    assert.equal(kvm.input._inputClosed,true);
});

test('a stalled peer is destroyed when graceful shutdown expires and leaves no listeners', async () => {
    const {kvm}=fixture();
    await kvm.close();
    for (const transport of [kvm.relay,kvm.ctrl]) {
        assert.equal(transport.socket.destroyed,true);
        assert.equal(transport.socket.listenerCount('close'),0);
    }
});

test('one failed transport cannot skip the other close or report a successful cleanup', async () => {
    const {kvm}=fixture();
    kvm.relay.close=()=>{throw Error('broken close');};
    kvm.relay.socket.destroy=()=>{throw Error('destroy failed');};
    const result=kvm.close();
    kvm.ctrl.socket.destroy();
    await assert.rejects(result,/destroy failed/);
    assert.equal(kvm.isTransportDestroyed(),false);
    assert.equal(kvm.ctrl.closes,1);
    assert.equal(kvm.ctrl.socket.listenerCount('close'),0);
});
