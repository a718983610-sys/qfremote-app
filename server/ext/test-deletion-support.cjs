'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../friends/support/support-store');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-support-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const open = () => createStore(dir);
  const store = open();
  store.putSession({ id: 'a', user: 'Alice' });
  store.putSession({ id: 'b', user: 'bob' });
  store.putSession({ id: 'v', verifiedAccount: 'ALICE' });
  store.putSession({ id: 'anon', contactEmail: 'alice' });
  store.putTicket({ id: 't1', sessionId: 'a', user: 'alice' });
  store.putTicket({ id: 't2', sessionId: 'b', verifiedAccount: 'bob' });
  for (const sessionId of ['a','b','v','anon']) store.appendMessage({ sessionId, text: 'test ' + sessionId });
  for (const user of ['alice','Bob',null]) store.appendUnhit({ user, text: 'test' });
  const file = suffix => path.join(dir, 'support-' + suffix);
  const lines = suffix => fs.readFileSync(file(suffix), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  return { store, open, file, lines };
}

test('purge one verified owner, never infer ownership from contact text or the absence of other users', t => {
  const { store, open, lines } = setup(t);
  const inFlight = store.getSession('a');
  const ticket = store.getTicket('t1');
  store.purgeAccount?.('alice');
  assert.equal(open().getSession('a'), null);
  assert.deepEqual(Object.keys(open().allSessions()), ['b', 'anon']);
  assert.deepEqual(Object.keys(open().allTickets()), ['t2']);
  assert.deepEqual(lines('messages.jsonl').map(m => m.sessionId), ['b', 'anon']);
  assert.deepEqual(lines('unhits.jsonl').map(m => m.user), ['Bob', null]);
  assert.throws(() => store.putSession(inFlight));
  assert.throws(() => store.putTicket(ticket));
  assert.equal(store.purgeAccount('Alice').ok, true);
});

test('an owned ticket still identifies its messages if the session file no longer has that row', t => {
  const { store, lines } = setup(t);
  store.putTicket({ id: 'old', user: 'alice', sessionId: 'expired' });
  store.appendMessage({ sessionId: 'expired', text: 'owned' });
  assert.equal(store.purgeAccount('alice').ok, true);
  assert.deepEqual(lines('messages.jsonl').map(m => m.sessionId), ['b', 'anon']);
});

test('messages are removed before session ownership can be lost on partial commit', t => {
  const { store, open, file, lines } = setup(t);
  fs.mkdirSync(file('tickets.json.tmp'));
  assert.equal(store.purgeAccount('alice').ok, false);
  assert.ok(open().getSession('a'));
  fs.rmdirSync(file('tickets.json.tmp'));
  assert.equal(open().purgeAccount('alice').ok, true);
  assert.equal(open().getSession('a'), null);
  assert.deepEqual(lines('messages.jsonl').map(m => m.sessionId), ['b', 'anon']);
});

test('a torn log or an ambiguous session is not an empty successful purge', t => {
  const { store, file, open } = setup(t);
  const log = file('unhits.jsonl'), good = fs.readFileSync(log);
  fs.appendFileSync(log, '{');
  assert.equal(store.purgeAccount('alice').ok, false);
  assert.ok(open().getTicket('t1'));
  fs.writeFileSync(log, good);
  store.putSession({ id: 'c', user: 'bob', verifiedAccount: 'alice' });
  assert.equal(store.purgeAccount('alice').ok, false);
  assert.ok(open().getSession('c'));
});
