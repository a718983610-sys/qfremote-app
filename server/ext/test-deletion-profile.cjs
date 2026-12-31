'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProfileCore } = require('./profile-core');

function setup(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-profile-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const file = name => path.join(dataDir, name);
  const save = (name, obj) => fs.writeFileSync(file(name), JSON.stringify(obj));
  const read = name => JSON.parse(fs.readFileSync(file(name)));
  save('profiles.json', { users: {
    alice: { nickname: 'old', theme: 'personal', customIcon: 'private', iconId: 7 },
    bob: { nickname: 'keep', theme: 'other' },
  } });
  save('profile-mod.json', { seq: 3, items: [
    { id: 'pm_1', username: 'ALICE', snapshotFile: 'pm_1.img' },
    { id: 'pm_2', username: 'alice', nicknameSnapshot: 'old', appealNote: 'private' },
    { id: 'pm_3', username: 'bob', snapshotFile: 'pm_3.img' },
  ] });
  const open = extra => createProfileCore({ dataDir, ...extra });
  const service = open();
  for (const name of ['avatars/alice.img', 'avatars/ALICE.img.tmp', 'avatars/bob.img',
    'avatars-mod/pm_1.img', 'avatars-mod/pm_3.img']) fs.writeFileSync(file(name), 'test');
  return { read, save, service, open, file };
}

test('resetting nickname and avatar is not account erasure', t => {
  const { read, service, open, file } = setup(t);
  const out = service.purgeAccount ? service.purgeAccount('Alice') :
    service.adminReset('alice', { resetNickname: true, resetAvatar: true }, Date.now());
  assert.equal(out.ok, true);
  assert.deepEqual(read('profiles.json').users, { bob: { nickname: 'keep', theme: 'other' } });
  assert.deepEqual(read('profile-mod.json').items.map(r => r.id), ['pm_3']);
  assert.equal(read('profile-mod.json').seq, 3);
  for (const name of ['avatars/alice.img', 'avatars/ALICE.img.tmp', 'avatars-mod/pm_1.img'])
    assert.equal(fs.existsSync(file(name)), false);
  assert.equal(fs.existsSync(file('avatars/bob.img')), true);
  assert.equal(fs.existsSync(file('avatars-mod/pm_3.img')), true);
  assert.equal(open().purgeAccount('alice').removed, 0);
  assert.equal(service.viewOf('alice').nickname, null);
  assert.equal(service.listRecords('alice').length, 0);
});

test('profile rename or snapshot unlink failure is visible and retryable', t => {
  const { file, service, read, open } = setup(t);
  const unlink = fs.unlinkSync;
  const fault = t.mock.method(fs, 'unlinkSync', name => {
    if (name === file('avatars-mod/pm_1.img')) throw new Error('busy');
    return unlink(name);
  });
  assert.equal(service.purgeAccount('alice').ok, false);
  assert.equal(read('profile-mod.json').items.length, 3);
  fault.mock.restore();
  fs.mkdirSync(file('profiles.json.tmp'));
  assert.equal(service.purgeAccount('alice').ok, false);
  fs.rmdirSync(file('profiles.json.tmp'));
  assert.equal(open().purgeAccount('alice').ok, true);
  assert.equal(read('profiles.json').users.alice, undefined);
  assert.equal(read('profile-mod.json').items.length, 1);
});

test('malformed, ambiguous and repaired review stores never delete an unrelated snapshot', t => {
  const { service, file, read, save } = setup(t);
  const original = read('profile-mod.json');
  fs.writeFileSync(file('profile-mod.json'), '{');
  assert.equal(service.purgeAccount('alice').ok, false);
  assert.equal(fs.readFileSync(file('profile-mod.json'), 'utf8'), '{');
  const ambiguous = structuredClone(original);
  ambiguous.items[0].snapshotFile = 'pm_3.img';
  save('profile-mod.json', ambiguous);
  assert.equal(service.purgeAccount('alice').ok, false);
  save('profile-mod.json', original);
  assert.equal(service.purgeAccount('alice').ok, true);
  assert.equal(fs.readFileSync(file('avatars-mod/pm_3.img'), 'utf8'), 'test');
});

test('pending avatar review cannot recreate a profile after completion', async t => {
  const { open } = setup(t);
  let finish;
  const imageMod = () => new Promise(resolve => { finish = resolve; });
  const s = open({ imageMod });
  const submit = s.submit('alice', { avatar: { dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB', mime: 'image/png' } }, Date.now());
  assert.equal(typeof finish, 'function');
  assert.equal(s.purgeAccount('alice').ok, false);
  finish({ usable: true });
  await submit;
  assert.equal(s.purgeAccount('alice').ok, true);
  assert.equal(open().viewOf('alice').hasAvatar, false);
});
