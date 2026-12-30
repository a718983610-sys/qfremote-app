'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const { EventEmitter } = require('node:events');
const text = fs.readFileSync(require.resolve('./server'), 'utf8');
const start = text.indexOf('async function mcForceCloseUserSessions('), end = text.indexOf('// 在线改锁定 bit', start);
async function run(lockResult, unlockResult) {
  const edits = [];
  class Transport extends EventEmitter {
    constructor() { super(); setImmediate(() => this.emit('message', JSON.stringify({ action: 'userinfo' }))); }
    send(raw) {
      const command = JSON.parse(raw); let response;
      if (command.action === 'users') response = { action: 'users', users: [{ name: 'alice123', _id: 'user//alice123', siteadmin: 0 }] };
      else { edits.push(command); response = { responseid: command.responseid,
        result: command.responseid === 'qf-force-lock' ? lockResult : unlockResult }; }
      setImmediate(() => this.emit('message', JSON.stringify(response)));
    }
    close() {}
  }
  const call = vm.runInNewContext('(' + text.slice(start, end).trim() + ')', {
    ADMIN_EMAIL: 'owner@example.com', SITEADMIN_FULL: 0xFFFFFFFF, SITEADMIN_LOCKED_BIT: 32, MC_URL: 'ws://isolated.test',
    fs: { readFileSync: () => JSON.stringify({ svcUser: 'test', svcPass: 'test' }) },
    Buffer, setTimeout, clearTimeout, loadWebSocket: () => Transport, _acctSelfMod: null,
  });
  return { receipt: await call('alice123'), edits };
}
test('a rejected account lock cannot confirm recovery session closure', async () => {
  for (const result of ['denied', undefined, 'error']) {
    const x = await run(result, 'ok');
    assert.equal(x.receipt.pushed, false);
    assert.equal(x.edits.length, 1);
  }
});
test('a rejected account restore remains visibly unconfirmed and is retried without claiming restored permissions', async () => {
  const x = await run('ok', 'denied');
  assert.equal(x.receipt.detail, 'closed-restore-unconfirmed');
  assert.equal(x.edits.length, 3);
});
test('matching successful MeshCentral command receipts confirm closure and restore the original rights', async () => {
  const x = await run('ok', 'ok');
  assert.equal(x.receipt.pushed, true); assert.equal(x.receipt.detail, 'closed-and-restored');
  assert.equal(x.edits.length, 2); assert.equal(x.edits[1].siteadmin, 0);
});
