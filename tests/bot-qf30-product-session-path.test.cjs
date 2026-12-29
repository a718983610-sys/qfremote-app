'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveProductSessionFile,
  usesExtProductSession,
} = require('../server/ext/product-session-path');

function write(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

test('same-directory product-session wins over the parent layout', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ps-both-'));
  const from = path.join(base, 'qfremote-ext', 'server.js');
  const live = path.join(base, 'qfremote-ext', 'product-session', 'api-key-desk.cjs');
  const old = path.join(base, 'product-session', 'api-key-desk.cjs');
  write(from, '');
  write(live, 'live');
  write(old, 'old');
  const resolved = resolveProductSessionFile('api-key-desk.cjs', from);
  assert.equal(resolved, live);
  assert.equal(fs.readFileSync(resolved, 'utf8'), 'live');
  assert.equal(usesExtProductSession(resolved, from), true);
});

test('repo layout still resolves server/product-session from server/ext', () => {
  const from = path.resolve(__dirname, '../server/ext/server.js');
  const resolved = resolveProductSessionFile('api-key-desk.cjs', from);
  assert.equal(resolved, path.resolve(__dirname, '../server/product-session/api-key-desk.cjs'));
  assert.equal(usesExtProductSession(resolved, from), false);
});

test('parent layout alone resolves but is not the ext tree', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ps-parent-'));
  const from = path.join(base, 'qfremote-ext', 'server.js');
  const old = path.join(base, 'product-session', 'api-key-desk.cjs');
  write(from, '');
  write(old, 'old');
  const resolved = resolveProductSessionFile('api-key-desk.cjs', from);
  assert.equal(resolved, old);
  assert.equal(usesExtProductSession(resolved, from), false);
});

test('a path-like module name is refused', () => {
  const from = path.resolve(__dirname, '../server/ext/server.js');
  assert.throws(
    () => resolveProductSessionFile('../api-key-desk.cjs', from),
    (err) => err && err.code === 'BAD_PRODUCT_SESSION_NAME',
  );
});

test('missing both layouts names the ext directory first', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-ps-none-'));
  const from = path.join(base, 'qfremote-ext', 'server.js');
  write(from, '');
  assert.throws(
    () => resolveProductSessionFile('api-key-desk.cjs', from),
    (err) => err && err.code === 'PRODUCT_SESSION_MISSING'
      && Array.isArray(err.tried)
      && err.tried[0] === path.join(base, 'qfremote-ext', 'product-session', 'api-key-desk.cjs'),
  );
});

test('server.js does not require ../product-session', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../server/ext/server.js'), 'utf8');
  assert.equal(src.includes("require('../product-session/"), false);
  assert.equal(src.includes('require("../product-session/'), false);
  assert.equal(src.includes("require('./product-session-path')"), true);
});

test('Pro authority publisher loads its actual .js gate in both deployment layouts', t => {
  const {loadProductSession} = require('../server/ext/product-session-path');
  const repo = path.resolve(__dirname, '../server/ext/server.js');
  const gate = loadProductSession('fast-lane-gate.js', repo);
  const wanted = {account:'alice',deviceId:'dev',keyId:'key',nodeId:'node//test',tokenId:'token'};
  const secret = 'test-only-authority';
  const now = Date.now();
  const doc = gate.encodeFastAuthority([wanted],secret,now);
  assert.equal(gate.inspectFastAuthority(doc,secret,wanted,now).ok,true);
  assert.equal(gate.inspectFastAuthority(doc,secret,wanted,now+1001).ok,false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'qfr-authority-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const from = path.join(dir,'server.js');
  write(path.join(dir,'product-session','fast-lane-gate.js'), 'module.exports = 42');
  assert.equal(loadProductSession('fast-lane-gate.js',from),42);
  for (const name of ['../fast-lane-gate.js','fallback.js','fast-lane-gate.js?']) {
    assert.throws(()=>loadProductSession(name,from), {code:'BAD_PRODUCT_SESSION_NAME'});
  }
});
