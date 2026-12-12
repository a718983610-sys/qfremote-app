'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serviceFixture } = require('../../tests/service-fixture.cjs');
const valid = { username: 'Alice001', password: 'fixture-password-123', password2: 'fixture-password-123' };
const fixture = (t, opts) => serviceFixture(t, 'server/register/server.js', 'QFREG_CONFIG', opts);
test('registration creates normalized ordinary account and records no password in audit', async t => {
  const f = await fixture(t);
  const r = await f.request('/api/register', { method: 'POST', body: valid });
  assert.equal(r.status, 200); assert.equal(r.json.ok, true);
  const cmd = f.commands.find(c => c.action === 'adduser');
  assert.equal(cmd.username, 'alice001'); assert.equal(cmd.pass, valid.password);
  assert.equal(cmd.siteadmin, undefined); assert.equal(cmd.meshid, undefined);
  const audit = fs.readFileSync(path.join(f.dir, 'service.log'), 'utf8');
  assert.equal(audit.includes(valid.password), false);
  assert.equal(fs.readFileSync(path.join(f.dir, 'accounts.jsonl'), 'utf8').includes('alice001'), true);
});
test('duplicate account returns exact message and records a failed attempt', async t => {
  const f = await fixture(t, { result: 'User already exists' });
  const r = await f.request('/api/register', { method: 'POST', body: valid });
  assert.equal(r.json.ok, false); assert.equal(r.json.msg, '该账号已被注册');
  const state = JSON.parse(fs.readFileSync(path.join(f.dir, 'state.json')));
  assert.equal(Object.values(state.devices)[0].fails, 1);
});
test('invalid registration does not send MeshCentral account creation command', async t => {
  const f = await fixture(t);
  const r = await f.request('/api/register', { method: 'POST', body: { ...valid, password2: 'mismatch' } });
  assert.equal(r.json.ok, false); assert.equal(f.commands.length, 0);
});
test('six failures block subsequent valid registration without increasing ban count', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 6; i++) {
    const r = await f.request('/api/register', { method: 'POST', body: { username: 'bad' } });
    assert.equal(r.status, i === 5 ? 403 : 200);
  }
  const r = await f.request('/api/register', { method: 'POST', body: valid });
  assert.equal(r.status, 403); assert.equal(r.json.banned, true);
  const state = JSON.parse(fs.readFileSync(path.join(f.dir, 'state.json')));
  assert.equal(Object.values(state.devices)[0].fails, 6); assert.equal(f.commands.length, 0);
});
test('registration page establishes device cookie and disables caching', async t => {
  const f = await fixture(t), r = await f.request('/register');
  assert.equal(r.status, 200); assert.match(r.cookie, /qfr_did=/);
  assert.equal(r.headers.get('cache-control'), 'no-store'); assert.match(r.raw, /register/i);
});
