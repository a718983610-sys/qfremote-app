'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const row = (account, id = 'ticket_1') => JSON.stringify({ account, id, status: 'stored', text: 'test feedback' }) + '\n';
function fixture(t, data) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-feedback-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'account-feedback.jsonl');
  fs.writeFileSync(file, data);
  const open = () => require('./account-feedback.cjs').createFeedbackStore({ dataDir: dir });
  return { file, open, read: () => fs.readFileSync(file, 'utf8') };
}

test('deletion covers mixed-case feedback, failed and duplicate rows, not another account with the same ticket', t => {
  const peer = row('bob');
  const { open, read } = fixture(t, row('Alice') + row('alice') + peer +
    JSON.stringify({ id: 'tick_2', account: 'ALICE', status: 'failed' }) + '\n');
  const store = open();
  assert.equal(store.purge('alice').ok, true);
  assert.equal(read(), peer);
  assert.equal(open().purge('alice').removed, 0);
});

test('startup damage or an invalid line arriving later prevents destructive rewrite', t => {
  for (const bad of ['{torn', '{}\n', 'null\n', '{"account":"alice"}\n']) {
    const good = row('alice') + row('bob');
    const { file, read, open } = fixture(t, good + bad);
    const store = open();
    assert.equal(store.purge('alice').ok, false);
    assert.equal(read(), good + bad);
    fs.writeFileSync(file, good);
    assert.equal(store.purge('alice').ok, true);
    fs.appendFileSync(file, bad);
    assert.equal(store.purge('alice').ok, false);
    assert.equal(read(), row('bob') + bad);
  }
});

test('preserve new peer rows, reject write errors and retry from disk', t => {
  const { file, read, open } = fixture(t, row('alice') + row('bob'));
  const store = open();
  fs.appendFileSync(file, row('charlie'));
  fs.mkdirSync(file + '.tmp-' + process.pid);
  assert.equal(store.purge('alice').ok, false);
  assert.equal(store.list('alice').length, 1);
  fs.rmdirSync(file + '.tmp-' + process.pid);
  assert.equal(store.purge('alice').ok, true);
  assert.equal(read(), row('bob') + row('charlie'));
  assert.equal(open().list('alice').length, 0);
});

test('an old writer cannot put deleted feedback back under a new registration', t => {
  const { open } = fixture(t, row('alice'));
  const old = open();
  assert.equal(open().purge('alice').ok, true);
  assert.equal(old.submit('bob', 'later feedback', { ticket: 'ticket_2' }).ok, true);
  assert.equal(open().list('alice').length, 0);
});
