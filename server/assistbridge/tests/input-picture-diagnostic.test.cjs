'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fixture}=require('./control-fixture.cjs');
const {solidJpeg}=require('./helpers.cjs');

test('a small valid desktop JPEG is diagnostic and does not veto authorized input',async t=>{
  const {b,k,writes}=await fixture(t);
  const jpeg=solidJpeg(100,100,[30,70,110]);
  const packet=Buffer.alloc(8+jpeg.length);packet.writeUInt16BE(3);packet.writeUInt16BE(packet.length,2);jpeg.copy(packet,8);
  k._feedBinary(packet);
  assert.equal(k.screenState(),'locked','the legacy image heuristic misclassifies this real JPEG');
  const before=writes.length;
  const sent=await b.fastSendInput({opId:'small-desktop',tier:'snapshot',kind:'key',code:65});
  assert.equal(sent.ok,true,JSON.stringify(sent));
  assert.equal(sent.status,'SENT_UNCONFIRMED');
  assert.ok(writes.length>before);
  assert.equal(b.session.inputAvailable,true);
});

test('explicit host input lock and user control switch remain enforced',async t=>{
  const {b,k,writes}=await fixture(t);
  const before=writes.length;
  k.inputLocked=true;
  assert.equal((await b.fastSendInput({opId:'locked',tier:'snapshot',kind:'key',code:65})).ok,false);
  assert.equal(writes.length,before);
  k.inputLocked=false;b.cfg.controlEnabled=false;
  assert.equal((await b.fastSendInput({opId:'disabled',tier:'snapshot',kind:'key',code:65})).ok,false);
  assert.equal(writes.length,before);
});
