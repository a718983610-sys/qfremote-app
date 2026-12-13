'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseUsersDirectory } = require('./server');

const code = { code: 'DIRECTORY_UNAVAILABLE' };
test('only a real empty users array represents an empty directory', () => {
  assert.equal(parseUsersDirectory({ users: [] }).size, 0);
  for (const reply of [null, {}, { users: {} }, { ok: false, users: [] }, { error: 'fixture-failure', users: [] }]) {
    assert.throws(() => parseUsersDirectory(reply), code);
  }
});
test('a partial or duplicate identity list cannot replace the snapshot', () => {
  for (const invalid of [null, { name: 'missing-id' }, { _id: 'user//' }, { _id: 'user//ALICE' }, { _id: 'user//bob', siteadmin: '7' }]) {
    assert.throws(() => parseUsersDirectory({ users: [{ _id: 'user//alice' }, invalid] }), code);
  }
  const verified = parseUsersDirectory({ users: [{ _id: 'user//ALICE', siteadmin: 0 }, { _id: 'user/team/Bob' }] });
  assert.deepEqual([...verified.keys()], ['alice', 'bob']);
  assert.equal(verified.get('bob').id, 'user/team/Bob');
});
