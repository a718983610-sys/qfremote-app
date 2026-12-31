'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { purgeForumAccount } = require('../forum/server');
const actor = name => createHash('sha256').update('u:' + name).digest('hex');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-forum-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = {
    posts: { seq: 2, items: { p1: { id: 'p1', author: 'Alice', title: 'old', body: 'private', contentHash: 'fingerprint' },
      p2: { id: 'p2', author: 'bob', title: 'keep', likes: ['ALICE', 'carol'], reports: ['Alice'] } } },
    replies: { seq: 2, items: { r1: { id: 'r1', author: 'alice', postId: 'p2', body: 'owned' },
      r2: { id: 'r2', author: 'bob', postId: 'p2', parentId: 'r1', replyToAuthor: 'ALICE', body: 'peer' } } },
    profiles: { ALICE: { mute: true }, bob: {} },
    sessions: { sa: { user: 'alice' }, sb: { user: 'bob' } },
    views: { p2: { [actor('alice')]: 1, [actor('bob')]: 2 } },
    shares: { byPost: { p2: { [actor('alice')]: 1, [actor('bob')]: 2 } }, byActor: { [actor('alice')]: [1] } },
  };
  const files = {};
  for (const [name, value] of Object.entries(db)) {
    files[name] = path.join(dir, name + '.json');
    fs.writeFileSync(files[name], JSON.stringify(value));
  }
  const read = () => Object.fromEntries(Object.entries(files).map(([k, f]) => [k, JSON.parse(fs.readFileSync(f))]));
  const run = () => purgeForumAccount('alice', files, () => {});
  return { files, read, run, db };
}

test('forum purge removes authored content, interactions, local sessions and actor hashes', t => {
  const { run, read } = setup(t);
  if (purgeForumAccount) assert.equal(run().ok, true);
  const db = read();
  assert.doesNotMatch(JSON.stringify(db), /alice|private|owned|fingerprint/i);
  assert.equal(JSON.stringify(db).includes(actor('alice')), false);
  assert.equal(db.views.p2[actor('bob')], 2);
  assert.deepEqual(db.posts.items.p2.likes, ['carol']);
  assert.equal(db.posts.items.p2.title, 'keep');
  assert.equal(db.replies.items.r2.body, 'peer');
  assert.ok(db.sessions.sb);
  assert.ok(db.profiles.bob);
  assert.equal(run().ok, true);
  assert.deepEqual(read(), db);
});

test('preflight rejects every broken forum table before writing others and permits repair', t => {
  const { run, files, db } = setup(t);
  for (const [name, file] of Object.entries(files)) {
    fs.writeFileSync(file, '{broken');
    assert.equal(run().ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
    fs.writeFileSync(file, JSON.stringify(db[name]));
    assert.ok(JSON.parse(fs.readFileSync(files.profiles)).ALICE);
  }
  assert.equal(run().ok, true);
});

test('partial forum save failure and retry do not restore erased data or lose a peer', t => {
  const { files, run, read } = setup(t);
  fs.mkdirSync(files.sessions + '.tmp');
  assert.equal(run().ok, false);
  assert.ok(read().sessions.sa);
  fs.rmdirSync(files.sessions + '.tmp');
  assert.equal(run().ok, true);
  assert.doesNotMatch(JSON.stringify(read()), /alice|private|owned/i);
  assert.ok(read().sessions.sb);
});
