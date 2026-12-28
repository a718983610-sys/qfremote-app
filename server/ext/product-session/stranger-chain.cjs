'use strict';

// Isolation walk of the stranger chain. No register server, mailbox, mail,
// payment, or device. Each step is ISOLATED or GAP. Nothing here is acceptance.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const entry = require('../../webapp/entry-contract.js');
const { createApiKeyDesk } = require('./api-key-desk.cjs');
const { createFeedbackStore } = require('../account-feedback.cjs');
const { createAccountSelfService, DELETION_CHECKLIST, validateNewPassword } = require('../account-selfservice-core');
const { COMMAND_ITEM, defaults } = require('../permission-settings');
const { newRecord, earnCheckin } = require('../points-core');
const { planRollback } = require('../../../windows/update.js');
const { createLicenseCore } = require('../license-core');
const policy = require('../../../windows/reconnect-policy.js');

function step(id, status, evidence) {
  return { id, status, evidence, acceptance: false };
}


function syntheticCommerce(dir, now) {
  const note = { register: null, pay: null, pro: null };
  try {
    const lic = createLicenseCore({
      dir: path.join(dir, 'lic'),
      allowEmptyState: true,
      clock: () => now,
      mirrorFile: path.join(dir, 'mirror-status.json'),
    });
    const user = 'synth-' + crypto.randomBytes(4).toString('hex') + '@qfremote.top';
    const deviceHash = crypto.randomBytes(32).toString('hex');
    const chk = lic.registerCheck(deviceHash, '', now);
    if (chk.allow !== true) { note.register = 'refused:' + (chk.reason || ''); return note; }
    lic.registerSuccess(user, deviceHash, '', now);
    note.register = 'registered';
    const order = lic.createOrder(user, 'd30', now);
    const paid = lic.simPayCallback(order.id, order.amount, now);
    note.pay = paid.ok === true ? 'sim-pay-d30' : ('sim-pay:' + (paid.code || 'fail'));
    try {
      const proOrder = lic.createOrder(user, 'pro30', now);
      const proPaid = lic.simPayCallback(proOrder.id, proOrder.amount, now);
      note.pro = proPaid.ok === true ? 'sim-pay-pro30' : ('sim-pay-pro:' + (proPaid.code || 'fail'));
    } catch (e) { note.pro = 'pro-order:' + String(e && e.message || e); }
  } catch (e) { note.register = note.register || ('error:' + String(e && e.message || e)); }
  return note;
}

async function runStrangerChain() {
  const steps = [];
  const token = 'stranger-device-token';
  const deviceId = crypto.createHash('sha256').update(token).digest('hex');
  const desk = createApiKeyDesk({
    lookupDevice: () => ({ lookup: true, bound: true, owner: 'stranger@qfremote.top', deviceId, tokenHash: deviceId, revoked: false }),
  });
  const granted = desk.generate('Stranger@QFRemote.top', deviceId, token);
  const mismatch = desk.generate('stranger@qfremote.top', deviceId, token + '-nope');
  steps.push(step(
    'register-bind',
    granted.ok === true && mismatch.ok === false ? 'ISOLATED' : 'GAP',
    granted.ok
      ? 'device token sha256 matched the bound id; a different token was refused. HTTP register was not contacted.'
      : 'ownership gate did not behave as expected'
  ));

  const remote = entry.decideRemoteEntry({
    loggedIn: true, account: 'stranger@qfremote.top', deviceId, owned: true, online: true,
  });
  const cmds = entry.COMMANDS;
  const touch = cmds.includes('ui.click') && cmds.includes('ui.input');
  const files = cmds.includes('file.read') && cmds.includes('file.write');
  const gesture = entry.touchpadGesture({ x: 3, y: 4, w: 100, h: 80, pointers: 1, phase: 'move' });
  steps.push(step(
    'remote-input-file',
    remote.ok === true && touch && files && gesture.fullScreen === true ? 'ISOLATED' : 'GAP',
    'command list has ui.click, ui.input, file.read, file.write. No live session was opened.'
  ));

  const again = desk.downloadManual(granted.account, granted.id);
  steps.push(step(
    'api-manual',
    granted.ok === true && granted.manual.includes(granted.secret) && again.ok === true && !again.manual.includes(granted.secret)
      ? 'ISOLATED' : 'GAP',
    'secret is inside the first manual only'
  ));

  const channel = entry.decideViewChannel({ pro: true, choice: 'video' });
  const now = 1_700_000_000_000;
  const rec = newRecord(now);
  const checkin = earnCheckin(rec, 'dev-hash', now);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-stranger-'));
  const commerce = syntheticCommerce(dir, now);
  steps.push(step(
    'pro-invite-points',
    channel.channel === 'video' && checkin.ok === true ? 'ISOLATED' : 'GAP',
    'pro video choice and a server-clock check-in ran in memory. Synthetic account ' + (commerce.register || 'missing')
      + ', pay ' + (commerce.pay || 'missing') + ', pro ' + (commerce.pro || 'missing')
      + '. No invite mailbox and no live payment provider.'
  ));
  const store = createFeedbackStore({ dataDir: dir });
  const fb = store.submit('Stranger@QFRemote.top', '同号反馈');
  const claimed = entry.buildFeedback({ account: 'stranger@qfremote.top', text: '同号', claimedAccount: 'other@qfremote.top' });
  steps.push(step(
    'feedback',
    fb.account === 'stranger@qfremote.top' && claimed.code === 'ACCOUNT_MISMATCH' ? 'ISOLATED' : 'GAP',
    'feedback stored on the caller account; a claimed other account was rejected'
  ));

  const pw = validateNewPassword('Correct-horse-1', 'Correct-horse-1', 'stranger@qfremote.top');
  const svc = createAccountSelfService({ dataDir: path.join(dir, 'acct'), now: () => now, coolingMs: 1000 });
  const changed = await svc.changePassword(
    { username: 'stranger@qfremote.top', currentPassword: 'Old-password-1', newPassword: 'New-password-2', newPassword2: 'New-password-2', ip: '127.0.0.1' },
    {
      verifyPassword: async () => true,
      hashPassword: async () => ({ salt: 's', hash: 'h' }),
      setPasswordHash: async () => ({ ok: true }),
      invalidateSessions: async () => ({ ok: true, allRevoked: true, revokedCount: 0 }),
    }
  );
  steps.push(step(
    'password',
    'GAP',
    (pw.ok === true && changed && changed.passwordChanged === true
      ? 'password change ran in isolation. '
      : 'password change did not complete. ')
      + 'Recovery mail was not sent, so this step stays GAP.'
  ));

  const revoked = desk.revokeAccount('stranger@qfremote.top');
  steps.push(step(
    'revoke',
    revoked.ok === true && revoked.revoked >= 1 && desk.downloadManual('stranger@qfremote.top', granted.id).ok === false
      ? 'ISOLATED' : 'GAP',
    'account api keys revoked'
  ));

  const del = await svc.requestDeletion(
    { username: 'stranger@qfremote.top', password: 'pw', confirmText: '注销', ip: '127.0.0.1', clientNow: 1, executeAfter: 2 },
    { verifyPassword: async () => true }
  );
  const gate = svc.deletionGate('stranger@qfremote.top');
    steps.push(step(
      'logout-deletion',
      del.ok === true && del.authoritySource === 'server-clock' && del.executeAfter !== 2
        && gate.deletionPending === true && svc.deletionScope().length === 12
        ? 'ISOLATED' : 'GAP',
      '12-item scope is attached. The sweep runs unless QFEXT_ACCOUNT_DELETE_EXECUTE=0. Social purge is armed unless QFEXT_SOCIAL_DELETE=0. This walk did not start the listener and did not delete a production account.'
    ));

    const roll = planRollback('3.0.0', '2.4.4');
    const nsi = fs.readFileSync(path.join(__dirname, '../../../windows/installer.nsi'), 'utf8');
    steps.push(step(
      'upgrade-uninstall',
      roll.machine === false && roll.ok === true && nsi.includes('QuietUninstallString') ? 'ISOLATED' : 'GAP',
      'rollback decision is isolation-only. Installer source writes and removes the Run key. No installer was compiled.'
    ));

    const retry = policy.holdNetwork(20, 'network');
    const stop = policy.holdNetwork(1, 'credential');
    const userStop = policy.holdNetwork(1, 'cancelled');
    steps.push(step(
      'reconnect',
      retry.retry === true && retry.exhausts === false && stop.retry === false && userStop.retry === false ? 'ISOLATED' : 'GAP',
      'network keeps retrying with no attempt cap; credential and explicit disconnect stop. No socket was dropped.'
    ));

    const expired = entry.decideViewChannel({ pro: true, expired: true, choice: 'video' });
    steps.push(step(
      'expire-downgrade',
      expired.channel === 'video' && expired.sameKey === true && expired.refused === false ? 'ISOLATED' : 'GAP',
      'expired does not force snapshot or refuse video on the same key'
    ));

    const webCmds = [...entry.COMMANDS].sort();
    const serverCmds = Object.keys(COMMAND_ITEM).sort();
    const same = webCmds.length === serverCmds.length && webCmds.every((c, i) => c === serverCmds[i]);
    steps.push(step(
      'four-end',
      same ? 'GAP' : 'GAP',
      same
        ? 'web COMMANDS match server COMMAND_ITEM. Android and Windows packages were not built here, so four-end bytes stay GAP.'
        : 'web and server command lists diverged'
    ));

    const appJs = fs.readFileSync(path.join(__dirname, '../../webapp/app.js'), 'utf8');
    const site = /const QF_WEBSITE_URL = '([^']+)'/.exec(appJs);
    steps.push(step(
      'official-site',
      site && site[1] === 'https://qfremote.top/' ? 'ISOLATED' : 'GAP',
      site ? site[1] : 'missing'
    ));

    const d = defaults();
    steps.push(step(
      'permissions-default-on',
      d.master === true ? 'ISOLATED' : 'GAP',
      'master stays on. This walk did not add an allow or deny list.'
    ));

    return {
      formal: '0/8',
      machine: false,
      deletionChecklist: DELETION_CHECKLIST.length,
      steps,
    };
}

module.exports = { runStrangerChain };
