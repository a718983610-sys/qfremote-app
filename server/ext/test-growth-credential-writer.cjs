'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const crypto = require('node:crypto');
const applyPath = require.resolve('../loginshim/apply-pass');
const operationId = '14357a8b-a04d-4124-b335-809a6b4e118b';
function revision(user) {
  return crypto.createHash('sha256').update(JSON.stringify([user._id, user.creation ?? null, user.salt, user.hash])).digest('hex');
}
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-credential-writer-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = path.join(dir, 'meshcentral.db'), spool = path.join(dir, 'spool.json');
  const user = { _id: 'user//alice123', type: 'user', creation: 100, salt: 'old-salt', hash: 'old-hash', passchange: 100 };
  const peer = { _id: 'user//bob12345', type: 'user', salt: 'peer-salt', hash: 'peer-hash' };
  fs.writeFileSync(db, JSON.stringify(user) + '\n' + JSON.stringify(peer) + '\n', { mode: 0o600 });
  const payload = { username: 'alice123', salt: 'new-salt', hash: 'new-hash', operationId, expectedRevision: revision(user) };
  fs.writeFileSync(spool, JSON.stringify(payload), { mode: 0o600 });
  const map = file => {
    if (typeof file !== 'string') return file;
    if (file === '/opt/meshcentral/meshcentral-data') return path.dirname(db);
    if (file.startsWith('/opt/meshcentral/meshcentral-data/meshcentral.db')) return db + file.slice('/opt/meshcentral/meshcentral-data/meshcentral.db'.length);
    if (file.startsWith('/var/backups/qfremote/manual')) return path.join(dir, 'backups') + file.slice('/var/backups/qfremote/manual'.length);
    return file;
  };
  const mapped = new Proxy(fs, { get(target, property) {
    const fn = target[property];
    if (['readFileSync','writeFileSync','appendFileSync','mkdirSync','openSync','statSync','lstatSync','unlinkSync'].includes(property)) {
      return (file, ...args) => fn.call(target, map(file), ...args);
    }
    if (property === 'copyFileSync' || property === 'renameSync') return (a, b, ...args) => target[property](map(a), map(b), ...args);
    return typeof fn === 'function' ? fn.bind(target) : fn;
  } });
  async function run() {
    let status = 0, output = '';
    const context = {
      Buffer, Date, console: { log: (...s) => { output += s.join(' ') + '\n'; }, error: (...s) => { output += s.join(' ') + '\n'; } },
      process: { argv: [process.execPath, applyPath, spool], pid: process.pid,
        exit: code => { status = code; throw new Error('test-exit'); } },
      require: name => name === 'fs' ? mapped : name === 'net' ? { connect() {
        const socket = new EventEmitter(); socket.destroy = () => {};
        queueMicrotask(() => socket.emit('error', new Error('isolated service is stopped')));
        return socket;
      } } : createRequire(applyPath)(name),
    };
    try { await vm.runInNewContext(fs.readFileSync(applyPath, 'utf8'), context); } catch { if (!status) status = 1; }
    return { status, output };
  }
  const users = () => fs.readFileSync(db, 'utf8').trim().split('\n').map(JSON.parse);
  return { db, spool, user, peer, payload, run, users };
}
test('the same operation is acknowledged twice without a second credential write or changing another account', async t => {
  const x = setup(t);
  assert.equal((await x.run()).status, 0);
  const after = fs.readFileSync(x.db, 'utf8');
  const replay = await x.run();
  assert.equal(replay.status, 0);
  assert.equal(fs.readFileSync(x.db, 'utf8'), after);
  assert.match(replay.output, new RegExp('operation=' + operationId));
  assert.equal(x.users().filter(u => u._id === 'user//bob12345').length, 1);
  const changed = x.users().at(-1);
  assert.equal(changed.qfrCredentialResetReceipt.operationId, operationId);
});
test('a mismatched previous credential revision cannot overwrite a newer password', async t => {
  const x = setup(t);
  x.payload.expectedRevision = '0'.repeat(64);
  fs.writeFileSync(x.spool, JSON.stringify(x.payload));
  const before = fs.readFileSync(x.db, 'utf8');
  assert.notEqual((await x.run()).status, 0);
  assert.equal(fs.readFileSync(x.db, 'utf8'), before);
});
test('corrupt NeDB lines and invalid spool types fail without changing the original file', async t => {
  for (const bad of ['{torn\n', 'null\n', '[]\n', '{}\n']) {
    const x = setup(t);
    fs.appendFileSync(x.db, bad);
    const before = fs.readFileSync(x.db, 'utf8');
    assert.notEqual((await x.run()).status, 0);
    assert.equal(fs.readFileSync(x.db, 'utf8'), before);
  }
  const x = setup(t);
  x.payload.salt = { invalid: true }; fs.writeFileSync(x.spool, JSON.stringify(x.payload));
  const before = fs.readFileSync(x.db, 'utf8');
  assert.notEqual((await x.run()).status, 0);
  assert.equal(fs.readFileSync(x.db, 'utf8'), before);
});
test('standard NeDB index records remain valid and legacy callers still use the established writer', async t => {
  const x = setup(t);
  fs.appendFileSync(x.db, '{"$$indexCreated":{"fieldName":"name","unique":false}}\n{"$$indexRemoved":"old"}\n');
  delete x.payload.operationId; delete x.payload.expectedRevision;
  fs.writeFileSync(x.spool, JSON.stringify(x.payload));
  assert.equal((await x.run()).status, 0);
  assert.equal(x.users().at(-1).hash, 'new-hash');
});
test('a missing final newline is preserved as valid NeDB framing', async t => {
  const x = setup(t);
  fs.writeFileSync(x.db, fs.readFileSync(x.db, 'utf8').trimEnd());
  assert.equal((await x.run()).status, 0);
  assert.equal(x.users().at(-1).hash, 'new-hash');
});
test('an atomic publish failure leaves the complete original credential database intact', async t => {
  const x = setup(t), original = fs.readFileSync(x.db, 'utf8');
  const rename = fs.renameSync;
  const blocked = t.mock.method(fs, 'renameSync', (a, b) => {
    if (b === x.db) throw new Error('publish unavailable');
    return rename(a, b);
  });
  assert.notEqual((await x.run()).status, 0);
  assert.equal(fs.readFileSync(x.db, 'utf8'), original);
  blocked.mock.restore();
  assert.equal((await x.run()).status, 0);
});
test('a committed operation receipt is bound to current credentials and does not survive an unrelated password change', async t => {
  const x = setup(t);
  assert.equal((await x.run()).status, 0);
  const { readCredentialResetState } = require('../loginshim/credential-reset-receipt.cjs');
  assert.equal(readCredentialResetState(x.db, 'alice123', operationId).applied, true);
  assert.equal(readCredentialResetState(x.db, 'bob12345', operationId).applied, false);
  const latest = x.users().at(-1);
  latest.hash = 'another-credential';
  fs.appendFileSync(x.db, JSON.stringify(latest) + '\n');
  assert.equal(readCredentialResetState(x.db, 'alice123', operationId).applied, false);
});
