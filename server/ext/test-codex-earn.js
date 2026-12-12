'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('./points-core');
const T = Date.parse('2026-12-12T02:00:00Z');
test('legacy points migrate once and spending survives subsequent views', () => {
  const r = C.newRecord(T); r.totalSeconds = 21600;
  assert.equal(C.earnView(r, 'device', T).balance, 3);
  assert.equal(C.earnSpend(r, 2, 'fixture purchase', T).balance, 1);
  assert.equal(C.earnView(r, 'device', T).balance, 1);
});
test('checkin awards once per Shanghai day and recovers at midnight', () => {
  const r = C.newRecord(T);
  assert.equal(C.earnCheckin(r, 'device-1', T).balance, 1);
  assert.equal(C.earnCheckin(r, 'device-1', T + 1).code, 'ALREADY_CHECKED_IN');
  assert.equal(C.earnCheckin(r, 'device-1', Date.parse('2026-12-12T16:00:00Z')).balance, 2);
});
test('account daily cap combines checkin and usage across multiple devices', () => {
  const r = C.newRecord(T);
  C.earnCheckin(r, 'device-1', T);
  assert.equal(C.earnHeartbeat(r, 'device-2', 86400, T).grantedNow, 9);
  assert.equal(C.earnHeartbeat(r, 'device-3', 3600, T).grantedNow, 0);
  assert.equal(C.earnView(r, 'device', T).balance, 10);
});
test('shared device cap applies across accounts', () => {
  const shared = {}, a = C.newRecord(T), b = C.newRecord(T);
  assert.equal(C.earnHeartbeat(a, 'shared-device', 36000, T, shared).grantedNow, 10);
  assert.equal(C.earnCheckin(b, 'shared-device', T, shared).code, 'DAILY_CAP');
  assert.equal(C.earnHeartbeat(b, 'shared-device', 3600, T, shared).grantedNow, 0);
  assert.equal(C.earnView(b, 'shared-device', T).balance, 0);
});
test('insufficient spending is atomic and leaves ledger unchanged', () => {
  const r = C.newRecord(T); C.earnCheckin(r, 'device', T);
  const before = JSON.stringify(r);
  assert.equal(C.earnSpend(r, 2, 'too much', T).code, 'INSUFFICIENT');
  assert.equal(JSON.stringify(r), before);
});
test('clock rollback cannot reset checkin or the shared device daily cap', () => {
  const shared = {}, r = C.newRecord(T);
  C.earnCheckin(r, 'device', T, shared);
  C.earnHeartbeat(r, 'device', 36000, T, shared);
  assert.equal(C.earnCheckin(r, 'device', T - 86400000, shared).code, 'ALREADY_CHECKED_IN');
  assert.equal(C.earnHeartbeat(r, 'device', 3600, T - 86400000, shared).grantedNow, 0);
  assert.equal(C.earnView(r, 'device', T).balance, 10);
});
