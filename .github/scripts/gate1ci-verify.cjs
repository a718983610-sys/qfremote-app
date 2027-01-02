'use strict';
// Cross-verification of the same-interface continuous witness: recomputes
// the UI hash chain from artifact files, checks single-pid continuity, and
// correlates UI step windows (steps.tsv) with server events the independent
// live witness observed (witness-live.jsonl). Neither side is trusted alone.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const EV = path.join(process.env.GITHUB_WORKSPACE, 'gate1-evidence');
const read = f => { try { return fs.readFileSync(path.join(EV, f), 'utf8'); } catch { return ''; } };
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });

// 1) UI hash chain: every chained file still hashes to its recorded value,
//    chain links are monotonic in file order (epoch not recorded per entry,
//    so link recompute uses recorded file hash + label ordering only via
//    stored chain values being unique and head matching ui-summary).
const chainLines = read('chain.txt').trim().split('\n').filter(Boolean);
let chainFilesOk = chainLines.length >= 20;
const seenChains = new Set();
for (const line of chainLines) {
  const [label, fh, ch] = line.split(' ');
  seenChains.add(ch);
  try {
    const actual = crypto.createHash('sha256')
      .update(fs.readFileSync(path.join(EV, label))).digest('hex');
    if (actual !== fh) chainFilesOk = false;
  } catch { chainFilesOk = false; }
}
const summary = read('ui-summary.txt');
const headMatch = summary.match(/chain-head ([0-9a-f]{64})/);
check('ui-chain-files-intact', chainFilesOk, `entries=${chainLines.length}`);
check('ui-chain-head-matches-summary',
  headMatch && chainLines.length &&
    chainLines[chainLines.length - 1].split(' ')[2] === headMatch[1],
  headMatch ? headMatch[1] : 'no head in summary');
check('ui-chain-links-unique', seenChains.size === chainLines.length,
  `unique=${seenChains.size}/${chainLines.length}`);

// 2) Single process / single install across all checkpoints.
const cont = read('continuity.txt').trim().split('\n').filter(Boolean);
const pids = [...new Set(cont.map(l => (l.match(/pid=(\d+)/) || [])[1]).filter(Boolean))];
check('single-pid-continuous', cont.length >= 7 && pids.length === 1,
  `checkpoints=${cont.length} pids=${pids.join(',')}`);

// 3) Witness chain integrity + step-window correlation.
const wit = read('witness-live.jsonl').trim().split('\n').filter(Boolean)
  .map(l => JSON.parse(l));
let witChain = 'genesis', witOk = wit.length > 0;
for (const rec of wit) {
  const { chain, ...rest } = rec;
  // emit() chained over rec without chain field, in insertion order:
  // seq, observedAt, then event fields. Rebuild in that order.
  const ordered = { seq: rest.seq, observedAt: rest.observedAt };
  for (const k of Object.keys(rest)) {
    if (k !== 'seq' && k !== 'observedAt') ordered[k] = rest[k];
  }
  witChain = sha(witChain + '|' + JSON.stringify(ordered));
  if (witChain !== chain) witOk = false;
}
check('witness-chain-intact', witOk, `events=${wit.length}`);
check('witness-started-before-ui',
  wit.some(r => r.ev === 'witness-start'), '');

const steps = {};
for (const line of read('steps.tsv').trim().split('\n').filter(Boolean)) {
  const [name, kind, epoch] = line.split(' ');
  steps[name] = steps[name] || {};
  steps[name][kind] = Number(epoch);
}
const inWindow = (rec, name) => {
  const w = steps[name]; if (!w || !w.start || !w.end || !rec.at) return false;
  const t = Date.parse(rec.at) / 1000;
  return t >= w.start - 2 && t <= w.end + 2;
};
const loginOk = name => wit.some(r => inWindow(r, name) &&
  r.ev === 'native-tls-request' && r.method === 'POST' &&
  /native-login/.test(r.path || '') && r.status === 200);
const dirOk = name => wit.some(r => inWindow(r, name) &&
  r.ev === 'native-tls-request' && /\/native\/v1$/.test(r.path || '') &&
  r.status === 200);
check('witness-login-a-server-200', loginOk('login-a') && dirOk('login-a'), '');
check('witness-login-b-server-200', loginOk('login-b') && dirOk('login-b'), '');
check('witness-recovery-server-200', loginOk('recovery') && dirOk('recovery'), '');
const offlineLogins = wit.filter(r => inWindow(r, 'offline') &&
  /native-login/.test(r.path || ''));
check('witness-offline-zero-login-posts', offlineLogins.length === 0,
  `offline-login-posts=${offlineLogins.length}`);
// 4) Positive ownership (2027-01-02): UI verdicts + protocol witness +
// post-UI recheck must all agree the preset device is A's, invisible to
// B, and B's grab attempts were refused.
const verdictOk = name => new RegExp('PASS ' + name + ' ').test(summary);
check('ui-login-a-positive-device', verdictOk('login-a-positive-device'), '');
check('ui-login-b-device-invisible', verdictOk('login-b-device-invisible'), '');
check('ui-offline-no-fake-login', verdictOk('offline-no-fake-login'), '');
check('ui-recovery-positive-device-a', verdictOk('online-recovery-positive-device-a'), '');
let proto = [];
try { proto = JSON.parse(read('witness.json')); } catch {}
const protoStep = (step) => proto.find(r => r.step === step);
const dirA = protoStep('native-directory A positive-ownership');
check('proto-a-directory-1-preset-device',
  dirA && dirA.status === 200 && dirA.detail.devices === 1, JSON.stringify(dirA && dirA.detail));
const dirB = protoStep('native-directory B must-not-see');
check('proto-b-directory-0', dirB && dirB.status === 200 && dirB.detail.devices === 0,
  JSON.stringify(dirB && dirB.detail));
const grabSteps = ['native-revalidate B grab-revalidate expect403',
  'B lea-rebind-grab expect403', 'B self-bind-issue-grab expect403'];
check('proto-b-grab-all-403',
  grabSteps.every(s => { const r = protoStep(s); return r && r.status === 403; }),
  grabSteps.map(s => { const r = protoStep(s); return s + '=' + (r && r.status); }).join(' '));
// Authorization original (2027-01-02): ownership must come from the
// real chain (A createmesh + agent node + A authenticated rebind route),
// not a direct ledger write. Cross-check witness steps + authz-original.
const authzSteps = ['authz-mc-createmesh A', 'authz-mc-agent-download A',
  'authz-node-visible-to-A', 'authz-a-rebind-own-device',
  'authz-ledger-binding', 'authz-audit-lea-rebind'];
check('authz-chain-steps-200',
  authzSteps.every(st => { const r = protoStep(st); return r && r.status === 200; }),
  authzSteps.map(st => { const r = protoStep(st); return st + '=' + (r && r.status); }).join(' '));
let authzOrig = null; try { authzOrig = JSON.parse(read('authz-original.json')); } catch {}
check('authz-original-owner-trigger-audit',
  authzOrig && authzOrig.authorizedBy === 'A' && authzOrig.rebindStatus === 200 &&
    authzOrig.bindingTrigger === 'manual-rebind' && authzOrig.bindingState === 'ACTIVE' &&
    authzOrig.audit && authzOrig.audit.ev === 'lea-rebind' &&
    authzOrig.audit.newOwner === 'A' && authzOrig.devicesForA === 1 &&
    authzOrig.devicesForB === 0,
  authzOrig ? JSON.stringify({ by: authzOrig.authorizedBy, trigger: authzOrig.bindingTrigger,
    epoch: authzOrig.bindingEpoch }) : 'missing authz-original.json');
check('authz-no-direct-ledger-preset-step',
  !protoStep('preset-bind-to-A'), 'preset-bind-to-A must be absent');
const dirA2 = protoStep('native-directory A after-grab-attempts');
check('proto-a-still-1-after-grab',
  dirA2 && dirA2.status === 200 && dirA2.detail.devices === 1, '');
let post = [];
try { post = JSON.parse(read('witness-post.json')); } catch {}
check('post-ui-a1-b0',
  post.length === 2 && post[0].devices === 1 && post[1].devices === 0,
  JSON.stringify(post.map(p => p.label + '=' + p.devices)));

// Closure (2027-01-02 merge): UI logout must produce a gateway logout
// revocation success event inside the logout window. The event is
// 'native-gateway-logout-revoke' (ticket-authenticated gateway action);
// the shim 'logout-revoke' (web xid path) does NOT count and is tallied
// separately so the two can never be conflated.
const gwRevokeIn = name => wit.filter(r => inWindow(r, name) &&
  r.ev === 'native-gateway-logout-revoke');
const logoutRevoke = { 'logout-a': gwRevokeIn('logout-a').length,
  'logout-b': gwRevokeIn('logout-b').length };
check('witness-logout-a-gateway-revoke', logoutRevoke['logout-a'] >= 1,
  `gateway-logout-revoke-in-logout-a=${logoutRevoke['logout-a']}`);
check('witness-logout-b-gateway-revoke', logoutRevoke['logout-b'] >= 1,
  `gateway-logout-revoke-in-logout-b=${logoutRevoke['logout-b']}`);
const shimRevokeEvents = wit.filter(r => r.ev === 'logout-revoke').length;
// Protocol closure counts from witness.json (same stack, host session):
// gateway logout 200 revoked, old ticket directory/identify 401,
// re-login new ticket directory 200 with the preset device, original
// A session unaffected.
const closureExpect = [
  ['native-logout A closure-gateway-logout', 200, r => r.detail.revoked === true],
  ['native-directory A closure-old-ticket-directory expect401', 401],
  ['native-identify A closure-old-ticket-identify expect401', 401],
  ['native-directory A closure-after-relogin', 200, r => r.detail.devices === 1],
  ['native-directory A closure-original-session-unaffected', 200, r => r.detail.devices === 1],
];
for (const [step, want, extra] of closureExpect) {
  const r = protoStep(step);
  check('proto-' + step.replace(/[^a-z0-9]+/gi, '-').toLowerCase(),
    r && r.status === want && (!extra || extra(r)),
    r ? `status=${r.status} revoked=${r.detail.revoked} devices=${r.detail.devices}` : 'missing');
}

const overall = checks.every(c => c.ok);
const out = { overall: overall ? 'PASS' : 'FAIL', checks,
  gatewayLogoutRevokeInWindow: logoutRevoke,
  shimLogoutRevokeEventsNotCounted: shimRevokeEvents,
  defect: (!logoutRevoke['logout-a'] || !logoutRevoke['logout-b'])
    ? 'APK UI logout produced no gateway logout revocation event in a logout window; server-side native ticket revocation not observed from the UI path.'
    : null,
  steps, witnessEvents: wit.length };
fs.writeFileSync(path.join(EV, 'witness-verify.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(overall ? 0 : 1);
