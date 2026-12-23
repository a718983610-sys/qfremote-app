const {test} = require('node:test');
const assert = require('node:assert/strict');
const { newContinuity } = require('./view-continuity.cjs');
const page = 'b'.repeat(32), other = 'c'.repeat(32);
test('same proof and authoritative tuple can re-open exactly once', () => {
  let now=1000;
  const p=newContinuity(()=>now);
  const scope=['private-cookie-derived-id','A','L',3,'device1',25,260,2,4,6];
  const token=p.issue(page,scope,5000);
  assert.match(token,/^[a-f0-9]{64}$/);
  assert.equal(p.consume(token,other,scope),false);
  assert.equal(p.consume(token,page,scope.map((x,i)=>i===3?4:x)),false);
  assert.equal(p.consume(token,page,scope),true);
  assert.equal(p.consume(token,page,scope),false);
});
test('auth expiry bounds continuation and ninety seconds does not', () => {
  let now=1000;
  const p=newContinuity(()=>now), t=p.issue(page,['a'],1450);
  now=1450; assert.equal(p.consume(t,page,['a']),false);
  const u=p.issue(page,['a'],200000);
  now+=90000; assert.equal(p.consume(u,page,['a']),true);
  const v=p.issue(page,['a'],200000);
  now=200000; assert.equal(p.consume(v,page,['a']),false);
  const w=p.issue(page,['a'],5000);
  p.remove(w);
  assert.equal(p.consume(w,page,['a']),false);
});
test('explicit retirement and invalid headers cannot reopen a stream', () => {
  const p=newContinuity(()=>1000), t=p.issue(page,['a'],5000);
  p.remove(t);
  assert.equal(p.consume(t,page,['a']),false);
  assert.equal(p.issue('not-page',['a'],5000),null);
  assert.equal(p.consume('a'.repeat(63),page,['a']),false);
});
