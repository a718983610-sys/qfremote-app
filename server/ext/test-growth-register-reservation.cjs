'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), vm = require('node:vm');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const register = require('../register/server');
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-register-reservation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const factory = file => require('../register/registration-reservations.cjs').createRegistrationReservations(file);
if (process.send) {
  const out = factory(process.argv[2]).claim({ username: process.argv[3], ip: '8.8.8.8', deviceHash: process.argv[3] });
  process.send(out, () => { if (process.argv[4] !== 'hold') process.disconnect(); });
  if (process.argv[4] === 'hold') setInterval(() => {}, 1000);
} else {
  test('parallel real processes cannot both reserve the same registration IP', async t => {
    const file = path.join(folder(t), 'pending.json');
    const worker = name => new Promise((resolve, reject) => {
      const child = fork(__filename, [file, name], { execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
      child.once('message', resolve); child.once('error', reject);
      child.once('exit', code => { if (code) reject(new Error('claim worker exited ' + code)); });
    });
    const results = await Promise.all([worker('alice123'), worker('carol123')]);
    assert.equal(results.filter(r => r.ok).length, 1);
    assert.equal(results.filter(r => r.code === 'REGISTRATION_PENDING').length, 1);
  });
  test('pending and confirmed-created claims survive restart without adopting an account by IP or device', t => {
    const file = path.join(folder(t), 'pending.json'), store = factory(file);
    const op = store.claim({ username: 'alice123', ip: '8.8.8.8', deviceHash: 'device-A' });
    assert.equal(op.ok, true);
    assert.equal(store.created(op.id).ok, true);
    for (const params of [
      { username: 'alice123', ip: '8.8.8.8', deviceHash: 'device-A' },
      { username: 'bob12345', ip: '8.8.8.8', deviceHash: 'other' },
      { username: 'bob12345', ip: '1.1.1.1', deviceHash: 'device-A' },
    ]) assert.equal(factory(file).claim(params).code, 'REGISTRATION_PENDING');
    assert.equal(store.release('unknown-operation').ok, false);
    assert.equal(store.release(op.id).ok, true);
    assert.equal(factory(file).claim({ username: 'newuser1', ip: '8.8.8.8', deviceHash: 'device-A' }).ok, true);
  });
  test('SIGKILL preserves an unconfirmed create reservation and never steals it by elapsed time', async t => {
    const file = path.join(folder(t), 'pending.json');
    const child = fork(__filename, [file, 'alice123', 'hold'], {
      execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    t.after(() => child.kill('SIGKILL'));
    const done = once(child, 'exit');
    const [claim] = await Promise.race([once(child, 'message'),
      done.then(() => { throw new Error('claim worker did not issue a receipt'); })]);
    assert.equal(claim.ok, true);
    child.kill('SIGKILL');
    assert.equal((await done)[1], 'SIGKILL');
    assert.equal(factory(file).claim({ username: 'bob12345', ip: '8.8.8.8', deviceHash: 'new-device' }).code, 'REGISTRATION_PENDING');
  });
  test('a damaged reservation file or failed write is preserved and never grants a claim', t => {
    const file = path.join(folder(t), 'pending.json');
    fs.writeFileSync(file, '{broken');
    assert.equal(factory(file).claim({ username: 'alice123', ip: '8.8.8.8' }).ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
    fs.writeFileSync(file, JSON.stringify({ version: 1, claims: {} }));
    fs.mkdirSync(file + '.tmp');
    assert.equal(factory(file).claim({ username: 'alice123', ip: '8.8.8.8' }).ok, false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)).claims, {});
  });
  test('the actual registration handler serializes competing creates before a successful ledger commit', async t => {
    const file = path.join(folder(t), 'pending.json');
    let reservations;
    try { reservations = factory(file); } catch (e) {
      if (e.code !== 'MODULE_NOT_FOUND') throw e;
      // Lets the old handler demonstrate the race. The old handler ignores this
      // dependency property. The repaired handler uses the real persistent store.
      reservations = { claim: () => ({ ok: true, id: 'unused' }), created: () => ({ ok: true }), release: () => ({ ok: true }) };
    }
    let creates = 0, replies = [], release, registered = false;
    const wait = new Promise(resolve => { release = resolve; });
    const createAccount = async () => { creates++; await wait; return { ok: true }; };
    createAccount.reservations = reservations;
    const body = fs.readFileSync(require.resolve('../register/server'), 'utf8')
      .match(/  async function handleRegister\(req, res\) \{[\s\S]*?\n  \}/)[0];
    const sandbox = { ...register, crypto, Date, console, createAccount,
      state: { devices: {}, ipWindows: {} }, saveState() {}, log() {}, L6_MSG: 'existing',
      clientIp: () => '8.8.8.8', parseCookies: req => ({ qfr_did: req.device }),
      deviceKeyOf: (ip, did) => ip + did, shortHash: String,
      licInternal: async route => {
        if (route.endsWith('register-check')) return { ok: true, allow: !registered };
        registered = true; return { ok: true };
      },
      fs: { appendFileSync() {} }, accountsFile: 'unused',
      sendJson: (res, status, out) => { replies.push({ status, ...out }); },
    };
    const handle = vm.runInNewContext('(' + body + ')', sandbox);
    const req = name => {
      const stream = Readable.from([JSON.stringify({ username: name, password: 'Local1234', password2: 'Local1234' })]);
      stream.device = name; return stream;
    };
    const first = handle(req('alice123'), {});
    await new Promise(resolve => setImmediate(resolve));
    const second = handle(req('carol123'), {});
    await new Promise(resolve => setImmediate(resolve));
    const beforeRelease = creates;
    release();
    await Promise.all([first, second]);
    assert.equal(beforeRelease, 1);
    assert.equal(replies.filter(r => r.ok === true).length, 1);
    await handle(req('alice123'), {});
    assert.equal(creates, 1, 'a retry must not create again after the committed registration');
  });
}
