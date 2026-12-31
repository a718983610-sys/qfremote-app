'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { accountSecurityPageHtml } = require('./account-selfservice-page');
function renderer(v3) {
  const html = accountSecurityPageHtml({ deletionV3: v3 });
  const body = html.match(/function renderStatus\(j\) \{[\s\S]*?\n  \}/)[0];
  let result;
  const render = vm.runInNewContext('(' + body + ')', { v3,
    state: (text, action) => { result = { text, action }; },
    unavailable: () => { result = { unavailable: true }; },
  });
  return j => { render(j); return result; };
}
for (const v3 of [false, true]) {
  for (const phase of ['retry', 'uncertain']) {
    test('started cleanup displays honest incomplete state with no cancellation in page mode ' + v3 + ' phase ' + phase, () => {
      const out = renderer(v3)({ ok: true, pending: true, status: 'pending', phase,
        executeAfter: Date.now() + 5000 });
      assert.equal(out.action, 'retry');
      assert.match(out.text, /清理|核对/);
      assert.doesNotMatch(out.text, /可取消|已完成|截止/);
    });
  }
}
test('an unknown processing phase is not offered as a cancellable cooling period', () => {
  assert.equal(renderer(false)({ ok: true, pending: true, status: 'pending',
    phase: 'unsupported', executeAfter: Date.now() + 5000 }).unavailable, true);
});
test('a recorded request with failed revocation is shown as recorded and incomplete', () => {
  const html = accountSecurityPageHtml();
  const body = html.match(/function showReceipt\(httpOK, j, cancel\) \{[\s\S]*?\n  \}/)[0];
  let result;
  const show = vm.runInNewContext('(' + body + ')', { show: (id, message) => { result = message; } });
  show(true, { ok: false, code: 'DELETION_REQUEST_REVOKE', pending: true }, false);
  assert.match(result.msg, /已记录/);
  assert.match(result.msg, /未确认/);
});
test('both page modes keep the account security palette black, white and gray', () => {
  for (const deletionV3 of [false, true]) {
    const html = accountSecurityPageHtml({ deletionV3 });
    const colors = html.match(/#[a-f0-9]{6}\b/gi) || [];
    for (const hex of colors) {
      assert.equal(hex.slice(1, 3).toLowerCase(), hex.slice(3, 5).toLowerCase(), hex);
      assert.equal(hex.slice(3, 5).toLowerCase(), hex.slice(5).toLowerCase(), hex);
    }
  }
});
