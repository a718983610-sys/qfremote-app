'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {createStore} = require('./support-store');
const {createEngine} = require('./support');
const {createSupportRouter} = require('./http-router');
function storeFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'b6-support-'));
  t.after(() => fs.rmSync(dir,{force:true,recursive:true}));
  return {dir,store:createStore(dir)};
}

for (const [name, reply, expect] of [
  ['timeout',{ok:false,reason:'queue-timeout'},'timeout'],
  ['offline',{ok:false,reason:'no-key'},'unavailable'],
  ['malformed',{ok:'false',text:'not a valid reply'},'unavailable'],
  ['empty',{ok:true,text:'   '},'unavailable'],
  ['valid',{ok:true,text:'answer'},'ai'],
]) {
  test('AI response source: ' + name, async t => {
    const {store}=storeFixture(t);
    const engine=createEngine({store,providers:{},aiChannel:{ask:async () => reply}});
    const session=engine.newSession('user','example');
    const [out]=await engine.handleText(session,'zzzzqqqqxxxx');
    if (expect === 'ai') { assert.equal(out.kind,'ai'); assert.equal(out.channel,'ai'); }
    else { assert.notEqual(out.kind,'ai'); assert.equal(out.aiStatus,expect); }
    const [official]=await engine.handleText(session,'怎么加好友');
    assert.equal(official.kind,'answer');
    assert.equal(official.aiStatus,undefined);
  });
}

for (const action of ['reply','close']) {
  test('admin ' + action + ': disk failure cannot publish a phantom change', async t => {
    const {dir,store}=storeFixture(t);
    const engine=createEngine({store,providers:{}});
    const handler=createSupportRouter({store,engine,authenticateAdmin:async () => true});
    const server=http.createServer((req,res) => handler(req,res).catch(() => { res.writeHead(500); res.end('{}'); }));
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    t.after(() => {server.closeAllConnections();server.close();});
    const base='http://127.0.0.1:'+server.address().port+'/support/api/admin/';
    const ticket={id:'ticket',sessionId:'s',status:'open',messages:[],updatedAt:123};
    store.putTicket(ticket);
    const request=()=>fetch(base+action,{method:'POST',body:JSON.stringify({ticketId:'ticket',text:'reply'})});
    const tmp=path.join(dir,'support-tickets.json.tmp');
    fs.mkdirSync(tmp);
    const fail=await request();
    assert.equal(fail.status,503);
    assert.equal((await fail.json()).code,'TICKET_SAVE_FAILED');
    assert.deepEqual(store.getTicket('ticket'),ticket);
    assert.deepEqual(createStore(dir).getTicket('ticket'),ticket);
    fs.rmdirSync(tmp);
    const ack=await (await request()).json();
    assert.deepEqual(ack,{ok:true,ticketId:'ticket',action});
    const saved=createStore(dir).getTicket('ticket');
    assert.equal(saved.status,action==='close'?'closed':'open');
    assert.equal(saved.messages.length,action==='reply'?1:0);
    assert.deepEqual(saved,store.getTicket('ticket'));
  });
}
