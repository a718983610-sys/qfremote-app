'use strict';
const {test}=require('node:test');
const {EventEmitter}=require('node:events');
const {setImmediate:next}=require('node:timers/promises');
const assert=require('node:assert/strict');
const os=require('node:os'),path=require('node:path'),fs=require('node:fs');
const {createLeaChannel}=require('../lea-channel');

function harness(t,options={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-channel-'));
  const configPath=path.join(root,'config.json');
  fs.writeFileSync(configPath,JSON.stringify({svcUser:'qa',svcPass:'fixture',mcUrl:'wss://localhost'}));
  const state={sockets:[],sent:[],nodes:[{_id:'node//one',conn:1},{_id:'node//two',conn:1}]};
  class Socket extends EventEmitter {
    constructor() {
      super();
      state.sockets.push(this);
      queueMicrotask(()=>this.emit('message',JSON.stringify({action:'userinfo'})));
    }
    send(wire) {
      const m=JSON.parse(wire);
      state.sent.push(m);
      if (state.stall) return;
      queueMicrotask(()=>this.emit('message',JSON.stringify({action:m.action,responseid:m.responseid,nodes:state.nodes,result:'ok'})));
    }
    ping(){if (!state.halfOpen) this.emit('pong');}
    terminate(){this.closed=true;this.emit('close');}
  }
  const channel=createLeaChannel({configPath,WebSocketCtor:Socket,...options});
  t.after(()=>{channel.stop();fs.rmSync(root,{force:true,recursive:true});});
  return {channel,state};
}

test('cold concurrent commands coalesce inventory, status is fresh and an offline result never sticks',async t=>{
  const {state,channel}=harness(t);
  const ids=['one','node//one','two'];
  assert.deepEqual(await Promise.all(ids.map(id=>channel.checkDispatch(id))),[true,true,true]);
  assert.equal(state.sent.length,1);
  assert.equal(await channel.checkDispatch('one'),true);
  assert.equal(state.sent.length,1);
  state.nodes[0].conn=0;
  assert.equal(await channel.nodeOnline('one'),false);
  state.nodes[0].conn=1;
  assert.equal(await channel.checkDispatch('one'),true);
  assert.equal(state.sent.length,3);
});

test('a stalled inventory on a healthy connection reports unknown promptly and cannot claim online',async t=>{
  const {state,channel}=harness(t,{inventoryWaitMs:15});
  state.stall=true;
  const start=performance.now();
  assert.equal(await channel.checkDispatch('one'),'unknown');
  assert.ok(performance.now()-start<1000);
  assert.equal(channel._test.svc.pending.size,1);
  channel.stop();
  await next();
  assert.equal(channel._test.svc.pending.size,0);
  assert.equal(await channel.checkDispatch('one'),null);
});

test('lost socket resolves outstanding commands as uncertain and reconnects with clean inventory',async t=>{
  const {state,channel}=harness(t);
  await channel.checkDispatch('one');
  state.stall=true;
  const pending=channel.runCommand('one','fixture',4000);
  await next();
  const old=state.sockets[0];
  old.terminate();
  await assert.rejects(pending,e=>e.uncertain===true);
  assert.equal(channel._test.svc.pending.size,0);
  state.stall=false;
  state.nodes[0].conn=0;
  assert.equal(await channel.checkDispatch('one'),false);
  assert.equal(state.sent.filter(m=>m.action==='runcommands').length,1);
  old.emit('message',JSON.stringify({action:'close'}));
  old.emit('close');
  assert.equal(channel.status().ready,true);
  channel.stop();
  assert.equal(channel.status().ready,false);
  assert.equal(channel._test.svc.heartbeat,null);
});

test('missed pongs remain diagnostic, actual commands continue and explicit stop retires timers', async t=>{
  t.mock.timers.enable({apis:['setInterval','setTimeout','Date']});
  const {state,channel}=harness(t,{heartbeatMs:50});
  await channel.checkDispatch('one');
  t.mock.timers.tick(1500);
  assert.equal(channel.status().ready,true);
  state.halfOpen=true;
  t.mock.timers.tick(151);
  assert.notEqual(state.sockets[0].closed,true,'missing pong cannot close a writable API transport');
  assert.equal(channel.status().ready,true);
  assert.equal(await channel.runCommand('one','fixture',4000), 'ok');
  channel.stop();
  t.mock.timers.tick(60000);
  assert.equal(state.sockets.length,1);
});

test('a key invalidated while reconnecting cannot send when the socket becomes ready',async t=>{
  const {state,channel}=harness(t);
  let grant=true;
  const pending=channel.runCommand('one','fixture',4000,()=>grant);
  grant=false;
  await assert.rejects(pending,/dispatch-cancelled/);
  assert.equal(state.sent.length,0);
});
