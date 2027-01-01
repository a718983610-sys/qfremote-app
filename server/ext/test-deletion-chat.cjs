'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { convOf, createChatHandler } = require('../friends/chat/chat-server');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-chat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataFile = path.join(dir, 'chat-data.json');
  const pair = convOf('alice', 'bob'), keep = convOf('bob', 'carol');
  const x = { id: 'x', from: 'ALICE', to: 'bob', conv: pair, cipher: 'owned' };
  const y = { id: 'y', from: 'bob', to: 'carol', conv: keep, cipher: 'peer' };
  const data = {
    keys: { ALICE: { devices: { old: {} } }, bob: { pub: 'keep' } },
    sessions: { u: { user: 'Alice' }, v: { user: 'bob' } }, messages: { x, y },
    graveyard: { g: { id: 'g', from: 'bob', to: 'alice', conv: pair } },
    vault: { alice: [{ msgId: 'x', conv: pair, with: 'bob' }],
      bob: [{ msgId: 'x', conv: pair, with: 'alice' }, { msgId: 'y', conv: keep, with: 'carol' }] },
    readMarks: { [pair]: { alice: 1 }, [keep]: { carol: 1 } },
    traces: { [pair]: [{ by: 'alice' }], [keep]: [{ by: 'bob' }] },
    events: [{ seq: 1, type: 'msg', msg: x }, { seq: 2, type: 'msg', msg: y },
      { seq: 3, type: 'recall', parties: ['alice', 'bob'], conv: pair },
      { seq: 4, type: 'tomb', parties: ['bob', 'alice'], conv: pair }], eventSeq: 4,
  };
  fs.writeFileSync(dataFile, JSON.stringify(data));
  // Purge-only: do not require browser libsodium assets (absent on a clean
  // checkout without node_modules; that absence previously failed all 3 tests
  // in fixture construction, before any purge assertion ran).
  const open = () => createChatHandler({ dataFile, logFile: path.join(dir, 'chat.log'),
    mcUrl: 'wss://127.0.0.1:9/control.ashx', friendsFile: path.join(dir, 'friends.json'),
    allowMissingSodiumAssets: true });
  return { dataFile, data, handler: open(), open, read: () => JSON.parse(fs.readFileSync(dataFile)), keep };
}

test('chat erasure removes both sides of only the affected conversations and preserves sequence', t => {
  const { read, handler, open, data, keep } = fixture(t);
  if (handler.purgeAccount) assert.equal(handler.purgeAccount('alice').ok, true);
  else handler.purgeUserSessions('alice');
  const after = read();
  assert.doesNotMatch(JSON.stringify(after), /alice|owned/i);
  assert.deepEqual(after.messages, { y: { ...data.messages.y, seq: 2 } });
  assert.deepEqual(after.vault.bob, [data.vault.bob[1]]);
  assert.deepEqual(after.events, [data.events[1]]);
  assert.equal(after.eventSeq, 4);
  assert.deepEqual(after.traces[keep], data.traces[keep]);
  assert.deepEqual(after.readMarks[keep], data.readMarks[keep]);
  assert.deepEqual(after.sessions.v, data.sessions.v);
  assert.deepEqual(after.keys.bob, data.keys.bob);
  assert.equal(open().purgeAccount('Alice').ok, true);
  assert.deepEqual(read(), after);
});

test('a failed chat write leaves the on-disk owner intact until retry', t => {
  const { dataFile, handler, read, data } = fixture(t);
  const before = read();
  fs.mkdirSync(dataFile + '.tmp');
  assert.equal(handler.purgeAccount('alice').ok, false);
  assert.deepEqual(read(), before);
  fs.rmdirSync(dataFile + '.tmp');
  assert.equal(handler.purgeAccount('alice').ok, true);
  assert.doesNotMatch(JSON.stringify(read()), /alice/i);
});

test('chat refuses ambiguous ownership and reloads repaired data without erasing peers', t => {
  const { dataFile, handler, read, data, keep } = fixture(t);
  const wrong = structuredClone(data);
  wrong.messages.x.conv = keep;
  for (const bytes of ['{torn', '{}', JSON.stringify(wrong), JSON.stringify({ ...data, vault: [] })]) {
    fs.writeFileSync(dataFile, bytes);
    assert.equal(handler.purgeAccount('alice').ok, false);
    assert.equal(fs.readFileSync(dataFile, 'utf8'), bytes);
  }
  fs.writeFileSync(dataFile, JSON.stringify(data));
  assert.equal(handler.purgeAccount('alice').ok, true);
  assert.deepEqual(read().messages.y, data.messages.y);
});
