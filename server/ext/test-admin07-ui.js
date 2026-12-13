'use strict';
// Offline rendering tests only. Do not start services, bind a listener, issue a
// mutation, access the local user database, or import production configuration.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const admin = require('./page').adminPageHtml();
const account = require('./account-selfservice-page').accountSecurityPageHtml();

function script(html) {
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'inline page script missing');
  new vm.Script(match[1]);
  return match[1];
}
const adminScript = script(admin);
const accountScript = script(account);

function checkRolePredicate() {
  const source = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const fn = source.match(/function isAdmin\(auth\) \{[\s\S]*?\n\}/);
  assert.ok(fn);
  const allowed = vm.runInNewContext('(' + fn[0] + ')', {
    ADMIN_EMAIL: 'owner.invalid', SITEADMIN_FULL: 123
  });
  for (const [auth, expected] of [
    [null, false],
    [{ user: 'owner.invalid', siteadmin: 123 }, true],
    [{ user: 'owner.invalid', siteadmin: 0 }, false],
    [{ user: 'other.invalid', siteadmin: 123 }, false],
    [{ user: 'other.invalid', siteadmin: 0 }, false]
  ]) assert.equal(allowed(auth), expected);
  console.log('PASS: 5 synthetic owner predicate cases (not endpoint checks)');
}

function checkAdmin() {
  assert.match(admin, /id="create-btn"[^>]*>创建账号<\/button>\s*<\/div>\s*<div class="card">\s*<h2>账号列表<\/h2>/);
  assert.doesNotMatch(admin, /试用期内网页版可登录使用|付费购买入账（开通网页版）/);
  assert.match(admin, /试用不含网页版远程控制/);
  assert.match(admin, /网页版远程控制须真实付费并具备有效授权/);
  assert.equal(admin.match(/免费发放（不自动开通网页版远控）/g).length, 4);
  // Evaluate just the receipt branch, not the account creation handler.
  const receipt = adminScript.match(/if \(r\.trialOk[^]*?(?=\n    loadUsers\(\);)/);
  assert.ok(receipt);
  for (const trialOk of [true, false, undefined, 'true']) {
    const labels = [];
    vm.runInNewContext(receipt[0], {
      r: { trialOk, username: 'fixture' },
      showModal(title, text) { labels.push(text); }
    });
    assert.equal(labels.length, 1);
    if (trialOk === true) assert.match(labels[0], /试用已发放（仅限 Windows 和 Android 客户端）/);
    else {
      assert.match(labels[0], trialOk === false ? /试用发放未成功/ : /尚未确认试用发放/);
      assert.doesNotMatch(labels[0], /试用已发放/);
    }
  }
  console.log('PASS: account list nesting, Web eligibility labels, 4 trial receipts');
}

async function checkDeletionStatus() {
  assert.match(account, /id="del-form" hidden/);
  assert.match(account, /id="del-cancel" hidden/);
  assert.match(account, /id="del-retry" hidden/);
  const fields = new Map();
  const field = id => {
    if (!fields.has(id)) fields.set(id, { textContent: '', value: '', hidden: true });
    return fields.get(id);
  };
  const cases = [
    [401, { ok: false }, /重新登录/, 'retry'],
    [503, { ok: true, pending: false }, /无法确认/, 'retry'],
    [200, {}, /无法确认/, 'retry'],
    [200, { ok: false, pending: false }, /无法确认/, 'retry'],
    [200, { ok: true, pending: 'false' }, /无法确认/, 'retry'],
    [200, { ok: true, pending: false, status: 'unknown' }, /无法确认/, 'retry'],
    [200, { ok: true, pending: true, status: 'executed' }, /无法确认/, 'retry'],
    [200, { ok: true, pending: true, status: 'pending', executeAfter: null }, /无法确认/, 'retry'],
    [200, { ok: true, pending: true, status: 'pending', executeAfter: 1e30 }, /无法确认/, 'retry'],
    [200, 'invalid JSON', /无法确认/, 'retry'],
    [0, null, /无法确认/, 'retry'],
    [200, { ok: true, pending: false }, /没有进行中/, 'request'],
    [200, { ok: true, pending: false, status: 'cancelled' }, /已撤销/, 'request'],
    [200, { ok: true, pending: false, status: 'executed' }, /执行完成/, null],
    [200, { ok: true, pending: true, status: 'pending', executeAfter: 1 }, /已提交，尚未确认处理完成/, 'cancel'],
    [200, { ok: true, pending: true, status: 'pending', executeAfter: 4e12 }, /已提交，尚未确认处理完成/, 'cancel']
  ];
  let fixture;
  const calls = [];
  const context = {
    document: { getElementById: field },
    async fetch(url, opts = {}) {
      calls.push([url, opts.method || 'GET', opts.cache]);
      const [status, data] = fixture;
      if (!status) throw Error('offline');
      return { status, ok: status === 200, async json() {
        if (data === 'invalid JSON') throw Error('invalid JSON');
        return data;
      } };
    }
  };
  // Expose the status refresh and receipt renderer to the isolated VM only.
  // There is deliberately no POST transport or account service in this test.
  const isolated = accountScript.replace('  refreshDel();\n})();',
    '  globalThis.refresh = refreshDel; globalThis.receipt = showReceipt; refreshDel();\n})();');
  fixture = cases[0];
  vm.runInNewContext(isolated, context);
  assert.equal(field('del-form').hidden, true);
  assert.equal(field('del-cancel').hidden, true);
  for (const [index, row] of cases.entries()) {
    fixture = row;
    if (index === 0) await new Promise(resolve => setImmediate(resolve));
    else if (!field('del-retry').hidden) await field('del-retry').onclick();
    else await context.refresh();
    const [, , match, action] = row;
    assert.match(field('del-state').textContent, match);
    assert.equal(field('del-form').hidden, action !== 'request');
    assert.equal(field('del-cancel').hidden, action !== 'cancel');
    assert.equal(field('del-retry').hidden, action !== 'retry');
  }
  assert.equal(calls.length, cases.length);
  for (const call of calls) assert.deepEqual(call, ['/license/api/account/deletion-status', 'GET', 'no-store']);
  const receipts = [
    [true, { ok: true }, false, /已提交，不代表账号已删除/, 'ok'],
    [true, { ok: true }, true, /注销申请已撤销/, 'ok'],
    [false, { ok: true }, false, /未收到有效回执/, 'err'],
    [true, {}, false, /未收到有效回执/, 'err'],
    [true, { ok: false, code: 'VERIFY_FAILED', msg: 'do not echo' }, false, /核验未通过/, 'err'],
    [true, { ok: false, code: 'COOLING_EXPIRED' }, true, /冷静期已结束，无法撤销/, 'err']
  ];
  for (const [ok, json, cancel, message, style] of receipts) {
    context.receipt(ok, json, cancel);
    assert.match(field('del-msg').textContent, message);
    assert.doesNotMatch(field('del-msg').textContent, /do not echo/);
    assert.equal(field('del-msg').className, 'msg ' + style);
  }
  console.log('PASS: ' + cases.length + ' status views, retry, ' + receipts.length + ' receipt views, no POST');
}
checkRolePredicate();
checkAdmin();
checkDeletionStatus().catch(error => { console.error(error); process.exitCode = 1; });
