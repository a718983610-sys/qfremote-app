'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { admitSession } = require('./session-admission.cjs');

function row(id, startedAt) {
  return { id, startedAt };
}

test('within the cap nobody is removed', () => {
  const out = admitSession([row('a', 1), row('b', 2)], row('c', 3), 3);
  assert.equal(out.ok, true);
  assert.equal(out.evicted, null);
  assert.deepEqual(out.kept.map((s) => s.id), ['a', 'b', 'c']);
});

test('one past the cap removes only the oldest and keeps the incoming session', () => {
  const out = admitSession([row('old', 1), row('mid', 2), row('newish', 3)], row('incoming', 4), 3);
  assert.equal(out.evictedCount, 1);
  assert.equal(out.evicted.id, 'old');
  assert.deepEqual(out.kept.map((s) => s.id), ['mid', 'newish', 'incoming']);
  assert.equal(out.kept.some((s) => s.id === 'incoming'), true);
  assert.equal(out.kept.some((s) => s.id === 'mid'), true);
});

test('a second overflow still removes only one oldest, not the rest', () => {
  const crowded = [row('a', 1), row('b', 2), row('c', 3), row('d', 4)];
  const out = admitSession(crowded, row('e', 5), 2);
  assert.equal(out.evictedCount, 1);
  assert.equal(out.evicted.id, 'a');
  assert.deepEqual(out.kept.map((s) => s.id), ['b', 'c', 'd', 'e']);
});

test('logging in again does not evict the current session', () => {
  const out = admitSession([row('self', 1), row('other', 2)], row('self', 9), 1);
  assert.equal(out.evicted && out.evicted.id, 'other');
  assert.deepEqual(out.kept.map((s) => s.id), ['self']);
});

test('bad cap is refused', () => {
  assert.equal(admitSession([], row('a', 1), 0).code, 'BAD_CAP');
});
