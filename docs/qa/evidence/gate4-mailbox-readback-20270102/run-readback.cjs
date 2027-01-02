'use strict';
/* Gate4 mailbox readback: phase1 submit (relay pending) / phase2 retry after inbound readback.
   Authorized non-production mailbox only: Muse own mailbox variant address.
   No production form/relay switch touched; switches injected in this process only. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const core = require('/home/hatch/workspace/qfremote/gate4-feedback-20270101/wt/server/ext/feedback/feedback-core.js');

const EV = path.join(__dirname, 'evidence');
const DATA = path.join(EV, 'data');
const AUTHORIZED_TO = 'a262.5383536@muse.ai'; // dot-variant of Muse own mailbox a2625383536@muse.ai
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const phase = process.argv[2];

function guard(to) {
  return to === AUTHORIZED_TO
    ? { ok: true }
    : { ok: false, status: 403, code: 'TESTBOX_RECIPIENT_NOT_AUTHORIZED' };
}

async function main() {
  if (phase === 'phase1') {
    const probe = guard('unauthorized@example.com');
    let captured = null;
    const transport = {
      name: 'muse-mail-authorized-testbox',
      async send(message) {
        captured = Object.assign({ to: AUTHORIZED_TO }, message);
        fs.writeFileSync(path.join(EV, 'relay-payload.json'), JSON.stringify(captured, null, 2));
        return { ok: false, code: 'MAIL_HANDOFF_PENDING' };
      },
    };
    const relay = core.createFeedbackRelay({
      dataDir: DATA, transport,
      config: { publicFormEnabled: true, relayEnabled: true },
    });
    const r = await relay.submit(
      { content: 'QFRemote 第四门反馈真实邮箱读回测试（授权非生产测试箱，非生产反馈）。',
        platform: 'gate4-readback', source: 'authorized-testbox', appVersion: '3.0.0-candidate' },
      { ownerId: 'gate4-readback-owner', rateKey: 'gate4-readback' });
    const out = { phase, at: new Date().toISOString(), authorizedTo: AUTHORIZED_TO,
      unauthorizedProbe: probe, submit: r,
      payloadReference: captured && captured.reference,
      storeSha256: sha(fs.readFileSync(path.join(DATA, 'feedback.jsonl'), 'utf8')),
      ledgerSha256: sha(fs.readFileSync(path.join(DATA, 'feedback-ledger.jsonl'), 'utf8')) };
    fs.writeFileSync(path.join(EV, 'phase1.json'), JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out));
  } else if (phase === 'phase2') {
    const id = process.argv[3];
    const providerId = process.argv[4];
    if (!id || !providerId) throw new Error('phase2 needs id providerId');
    const transport = {
      name: 'muse-mail-authorized-testbox',
      async send(message) {
        if (message.reference !== id) return { ok: false, code: 'ID_MISMATCH' };
        return { ok: true, reference: message.reference, providerId, relayState: 'inbound-readback' };
      },
    };
    const relay = core.createFeedbackRelay({
      dataDir: DATA, transport,
      config: { publicFormEnabled: true, relayEnabled: true },
    });
    const r = await relay.retryRelay(id, { isAdmin: true });
    const lookup = relay.lookup(id, { ownerId: 'gate4-readback-owner' });
    const out = { phase, at: new Date().toISOString(), retry: r,
      lookup: { ok: lookup.ok, id: lookup.id, relayStatus: lookup.relayStatus },
      storeSha256: sha(fs.readFileSync(path.join(DATA, 'feedback.jsonl'), 'utf8')),
      ledgerSha256: sha(fs.readFileSync(path.join(DATA, 'feedback-ledger.jsonl'), 'utf8')) };
    fs.writeFileSync(path.join(EV, 'phase2.json'), JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out));
  } else {
    throw new Error('usage: phase1 | phase2 <id> <providerId>');
  }
}
main().catch(e => { console.error(e); process.exit(1); });
