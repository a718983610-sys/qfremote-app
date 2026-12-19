'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serviceFixture } = require('../../tests/service-fixture.cjs');
const valid = { username: 'Alice001', password: 'fixture-password-123', password2: 'fixture-password-123' };
async function fixture(t,opts) {
  const f=await serviceFixture(t,'server/register/server.js','QFREG_CONFIG',{...opts,registrationExcludedIPs:'93.184.216.90'});
  return {...f, request:(route,options={})=>f.request(route,{
    ...options,headers:{'cf-connecting-ip':'93.184.216.34',...options.headers}
  })};
}
test('unverified origin does not create account, IP quota, device-window or log', async t=>{
  const f=await serviceFixture(t,'server/register/server.js','QFREG_CONFIG',{registrationExcludedIPs:'93.184.216.90'});
  const r=await f.request('/api/register',{method:'POST',body:valid});
  assert.equal(r.status,503);assert.equal(r.json.code,'REGISTER_ORIGIN_UNVERIFIED');
  assert.equal(f.commands.length,0);assert.equal(fs.existsSync(path.join(f.dir,'state.json')),false);
});
test('registration keeps normalized account pending when license receipt is unavailable, without auditing password', async t => {
  const f = await fixture(t);
  const r = await f.request('/api/register', { method: 'POST', body: valid });
  // serviceFixture blocks outbound HTTP and supplies no internal license token.
  // Account creation succeeds, but trial activation must not be reported as confirmed.
  assert.equal(r.status, 200); assert.equal(r.json.ok, false);
  assert.equal(r.json.code, 'TRIAL_UNCONFIRMED');
  assert.equal(r.json.accountCreated, true); assert.equal(r.json.provisioning, 'pending');
  assert.notEqual(r.json.trialActivated, true);
  const cmd = f.commands.find(c => c.action === 'adduser');
  assert.equal(cmd.username, 'alice001'); assert.equal(cmd.pass, valid.password);
  assert.equal(cmd.siteadmin, undefined); assert.equal(cmd.meshid, undefined);
  const audit = fs.readFileSync(path.join(f.dir, 'service.log'), 'utf8');
  assert.equal(audit.includes(valid.password), false);
  assert.equal(audit.includes('trial-unconfirmed'), true);
  assert.equal(fs.readFileSync(path.join(f.dir, 'accounts.jsonl'), 'utf8').includes('alice001'), true);
  const state = JSON.parse(fs.readFileSync(path.join(f.dir, 'state.json'), 'utf8'));
  assert.equal(state.provisioningPending.alice001.username, 'alice001');
  assert.equal(state.provisioningPending.alice001.via, 'self-reg');
  assert.equal(state.provisioningPending.alice001.attempts, 1);
  assert.equal(Object.values(state.devices)[0].fails, 0);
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
