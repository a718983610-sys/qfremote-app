'use strict';
// Desensitize evidence text files before artifact upload: replace A/B/C
// usernames with labels and passwords with REDACTED in server logs,
// logcat and summaries. UI dumps were already scrubbed before hash
// chaining in gate1ci-ui.sh and are not touched here (chain integrity).
const fs = require('fs'), path = require('path');
const S = process.env.GATE1CI_STACK, EV = path.join(process.env.GITHUB_WORKSPACE, 'gate1-evidence');
const acct = JSON.parse(fs.readFileSync(path.join(S, 'accounts.json'), 'utf8'));
const pairs = [];
for (const label of ['A', 'B', 'C']) {
  pairs.push([acct[label].user, 'ACCOUNT-' + label]);
  pairs.push([acct[label].pass, 'REDACTED']);
}
if (acct.preset && acct.preset.deviceId)
  pairs.push([acct.preset.deviceId, 'DEVICE-A']);
if (acct.preset && acct.preset.meshId)
  pairs.push([acct.preset.meshId, 'MESH-A'],
             [String(acct.preset.meshId).replace(/^mesh\/\//, ''), 'MESH-A']);
let changed = 0;
for (const name of fs.readdirSync(EV)) {
  if (!/\.(log|txt|json|jsonl|tsv)$/.test(name)) continue;
  if (name.startsWith('ui-') || name === 'chain.txt') continue;
  const p = path.join(EV, name);
  let t = fs.readFileSync(p, 'utf8'), orig = t;
  for (const [raw, lab] of pairs) if (raw) t = t.split(raw).join(lab);
  if (t !== orig) { fs.writeFileSync(p, t); changed += 1; }
}
console.log('scrubbed files=' + changed);
