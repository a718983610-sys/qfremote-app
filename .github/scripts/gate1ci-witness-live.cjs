'use strict';
// Independent live witness (host side, outside emulator and app): tails the
// isolated stack's ext.log DURING the UI run and records every native
// request / logout-revoke event with observation time, sequence number and
// a sha256 hash chain, as it happens. It never reads UI state and the UI
// script never reads it; gate1ci-verify.cjs cross-checks the two afterwards.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const EV = path.join(process.env.GITHUB_WORKSPACE, 'gate1-evidence');
const SRC = path.join(EV, 'ext.log');
const OUT = path.join(EV, 'witness-live.jsonl');
fs.mkdirSync(EV, { recursive: true });
let offset = 0, seq = 0, chain = 'genesis', buf = '';
function emit(obj) {
  seq += 1;
  const rec = { seq, observedAt: new Date().toISOString(), ...obj };
  chain = crypto.createHash('sha256')
    .update(chain + '|' + JSON.stringify(rec)).digest('hex');
  rec.chain = chain;
  fs.appendFileSync(OUT, JSON.stringify(rec) + '\n');
}
emit({ ev: 'witness-start', src: 'ext.log' });
function pump() {
  let st;
  try { st = fs.statSync(SRC); } catch { return; }
  if (st.size < offset) offset = 0;
  if (st.size === offset) return;
  const fd = fs.openSync(SRC, 'r');
  const b = Buffer.alloc(st.size - offset);
  fs.readSync(fd, b, 0, b.length, offset);
  fs.closeSync(fd);
  offset = st.size;
  buf += b.toString('utf8');
  const lines = buf.split('\n');
  buf = lines.pop();
  for (const line of lines) {
    if (!line.includes('native-tls-request') && !line.includes('logout-revoke')) continue;
    try {
      const j = JSON.parse(line);
      // 'logout-revoke' = web shim xid path; 'native-gateway-logout-revoke'
      // = gateway logout action (ticket-authenticated). Never conflated:
      // the ev name is carried through verbatim.
      emit({ ev: j.ev, at: j.at, method: j.method || null,
             path: j.path || null, status: j.status || null,
             accountSha256: j.accountSha256 || null,
             authorityClosed: j.authorityClosed ?? null,
             registryClosed: j.registryClosed ?? null,
             userSha256: j.user ? crypto.createHash('sha256').update(j.user).digest('hex') : null });
    } catch { /* partial/non-json line: not an event */ }
  }
}
setInterval(pump, 400);
process.on('SIGTERM', () => { pump(); emit({ ev: 'witness-stop' }); process.exit(0); });
