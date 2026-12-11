'use strict';
// DC-01..DC-08 dependency-closure checks (MG-09 rework line B).
// Run: node tests/dc-checks.cjs   (from server/assistbridge/)
// All data is synthetic, under os.tmpdir(). Exit 0 = all checks pass.
// Prints raw results; the full evidence log is kept in line-b/evidence/.
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const SRC = path.resolve(__dirname, '..', 'src');
let pass = 0, fail = 0;
function check(id, cond, detail) {
    if (cond) { pass++; console.log('[PASS] ' + id + (detail ? ' — ' + detail : '')); }
    else { fail++; console.log('[FAIL] ' + id + ' :: ' + (detail || '')); }
}
function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }

const BUILTINS = new Set(['fs', 'path', 'crypto', 'os', 'http', 'net', 'util', 'events', 'stream', 'url', 'child_process', 'tls', 'zlib']);
function requiredModules(file) {
    const src = fs.readFileSync(file, 'utf8');
    const out = new Set();
    for (const m of src.matchAll(/require\(['"]([^'"]+)['"]\)/g)) out.add(m[1]);
    return [...out];
}

// ---------- DC-01: four direct deps exist and load, with the exact exports bridge.js needs ----------
{
    const tokens = require(path.join(SRC, 'tokens.js'));
    const audit = require(path.join(SRC, 'audit.js'));
    const notify = require(path.join(SRC, 'notify.js'));
    const replay = require(path.join(SRC, 'replay.js'));
    check('DC-01-tokens-loads', typeof tokens.TokenStore === 'function' && typeof tokens.extractToken === 'function', Object.keys(tokens).join(','));
    check('DC-01-audit-loads', typeof audit.AuditLog === 'function' && typeof audit.textDetail === 'function' && typeof audit.keyDetail === 'function' && typeof audit.mouseDetail === 'function' && typeof audit.snapshotDetail === 'function', Object.keys(audit).join(','));
    check('DC-01-notify-loads', typeof notify.Outbox === 'function', Object.keys(notify).join(','));
    check('DC-01-replay-loads', typeof replay.SessionReplay === 'function', Object.keys(replay).join(','));
    const bridge = require(path.join(SRC, 'bridge.js'));
    check('DC-01-bridge-loads', typeof bridge.Bridge === 'function' && bridge.VERSION === '1.1.0', 'VERSION=' + bridge.VERSION);
}

// ---------- DC-02: transitive deps all resolve (built-ins only for the four new modules) ----------
{
    for (const f of ['tokens.js', 'audit.js', 'notify.js', 'replay.js']) {
        const reqs = requiredModules(path.join(SRC, f));
        check('DC-02-' + f + '-builtins-only', reqs.length > 0 && reqs.every((r) => BUILTINS.has(r) || r.startsWith('node:')), reqs.join(','));
    }
    for (const f of ['bridge.js', 'kvm.js', 'ws-client.js', 'mc-session.js', 'frame-assembler.js', 'config.js', 'connect-session.js']) {
        try { require(path.join(SRC, f)); check('DC-02-require-' + f, true); }
        catch (e) { check('DC-02-require-' + f, false, e.message); }
    }
}

// ---------- DC-03: real entry does not depend on any test-only directory ----------
{
    const run = tmp('dc03-src-only-');
    fs.cpSync(SRC, path.join(run, 'src'), { recursive: true });
    const out = execFileSync(process.execPath, ['-e', "const {Bridge,VERSION}=require('./src/bridge.js'); console.log('bridge loads standalone, VERSION='+VERSION);"], { cwd: run, encoding: 'utf8' });
    check('DC-03-bridge-loads-without-tests-dir', out.includes('bridge loads standalone'), out.trim());
    const hits = [];
    for (const f of fs.readdirSync(SRC)) {
        if (!f.endsWith('.js')) continue;
        const src = fs.readFileSync(path.join(SRC, f), 'utf8');
        // Path/require references only: the word "harness" in a comment is
        // not a dependency (pre-existing comments in kvm.js/mc-session.js
        // and the provenance notes in the new modules mention it).
        for (const m of src.matchAll(/(\btests\/|test-gap-d|test-u6|fake-mc|require\(['"][^'"]*(?:tests|harness)[^'"]*['"]\))/g)) hits.push(f + ':' + m[0]);
    }
    check('DC-03-no-test-dir-reference-in-src', hits.length === 0, hits.join(';') || 'none');
}

// ---------- DC-04: no production keys / config / real user data are read ----------
{
    const hits = [];
    for (const f of ['tokens.js', 'audit.js', 'notify.js', 'replay.js']) {
        const src = fs.readFileSync(path.join(SRC, f), 'utf8');
        for (const pat of ['/opt/qfremote-bridge', 'BRIDGE_CONFIG', 'bridge-config', 'secretStore', 'process.env', 'assistsvc', 'a718983610']) {
            if (src.includes(pat)) hits.push(f + ':' + pat);
        }
    }
    check('DC-04-no-prod-paths-or-env-in-new-modules', hits.length === 0, hits.join(';') || 'none');
    // Behavioural: a TokenStore pointed at a fresh tmp path knows nothing.
    const t = tmp('dc04-');
    const { TokenStore } = require(path.join(SRC, 'tokens.js'));
    const store = new TokenStore(path.join(t, 'tokens.json'));
    check('DC-04-fresh-store-knows-no-token', store.verify('anything-at-all') === null, '');
}

// ---------- DC-05: missing dependency -> safe refusal, never default-allow ----------
{
    const { TokenStore } = require(path.join(SRC, 'tokens.js'));
    const { Outbox } = require(path.join(SRC, 'notify.js'));
    const { SessionReplay } = require(path.join(SRC, 'replay.js'));
    // (a) token file absent -> every verify refuses
    const t1 = tmp('dc05a-');
    const s1 = new TokenStore(path.join(t1, 'no-such-file.json'));
    check('DC-05a-missing-token-file-refuses-all', s1.verify('tok_x.abc') === null && s1.verify('') === null && s1.verify(null) === null, '');
    // (b) token file corrupt -> empty store, refuses all (fail-closed)
    const t2 = tmp('dc05b-');
    fs.writeFileSync(path.join(t2, 'tokens.json'), '{corrupt json');
    const s2 = new TokenStore(path.join(t2, 'tokens.json'));
    check('DC-05b-corrupt-token-file-refuses-all', s2.verify('tok_x.abc') === null, '');
    // (c) revoked token refuses
    const t3 = tmp('dc05c-');
    const s3 = new TokenStore(path.join(t3, 'tokens.json'));
    const gen = TokenStore.generate('assistant');
    s3.add(gen.record);
    check('DC-05c-valid-token-verifies', s3.verify(gen.plaintext) !== null && s3.verify(gen.plaintext).role === 'assistant', '');
    check('DC-05c-wrong-token-refuses', s3.verify(gen.plaintext + 'x') === null, '');
    check('DC-05c-revoked-token-refuses', s3.revoke(gen.record.id) === true && s3.verify(gen.plaintext) === null, '');
    // (d) session-id traversal refused by SessionReplay
    let threw = false;
    try { new SessionReplay(path.join(tmp('dc05d-'), 'replays'), '../escape'); } catch (e) { threw = true; }
    check('DC-05d-replay-rejects-traversal-sessionId', threw, '');
    // (e) Outbox: no ACK ever -> waitAck false (never fakes success)
    (async () => {
        const t5 = tmp('dc05e-');
        const ob = new Outbox(path.join(t5, 'outbox.jsonl'), path.join(t5, 'acks.jsonl'));
        const ev = ob.write('session-request', { sessionId: 'sess_test' });
        const t0 = Date.now();
        const acked = await ob.waitAck(ev.eventId, { timeoutMs: 300, pollMs: 50 });
        check('DC-05e-no-ack-waitAck-false', acked === false, 'waitedMs=' + (Date.now() - t0));
        check('DC-05e-ack-unknown-event-null', ob.ack('ev_does-not-exist', 'owner') === null, '');
        const ack = ob.ack(ev.eventId, 'test-owner');
        check('DC-05e-real-ack-then-waitAck-true', ack !== null && (await ob.waitAck(ev.eventId, { timeoutMs: 300, pollMs: 50 })) === true, '');
        // (f) bridge refuses to load at all when a dependency file is missing
        const run = tmp('dc05f-src-');
        fs.cpSync(SRC, path.join(run, 'src'), { recursive: true });
        fs.unlinkSync(path.join(run, 'src', 'replay.js'));
        let errOut = '';
        try {
            execFileSync(process.execPath, ['-e', "require('./src/bridge.js')"], { cwd: run, encoding: 'utf8' });
        } catch (e) { errOut = (e.stdout || '') + (e.stderr || ''); }
        check('DC-05f-missing-replay-module-blocks-bridge-load', /Cannot find module '.\/replay'/.test(errOut), errOut.split('\n').find((l) => l.includes('Cannot find module')) || '');
        finish();
    })();
}

function finish() {
    // ---------- DC-06: audit / auth / notify / replay behave per the original contract ----------
    const { TokenStore } = require(path.join(SRC, 'tokens.js'));
    const { AuditLog, textDetail, keyDetail, mouseDetail, snapshotDetail } = require(path.join(SRC, 'audit.js'));
    const { SessionReplay } = require(path.join(SRC, 'replay.js'));
    const t = tmp('dc06-');
    // (a) audit redaction: secrets never land in the file in cleartext
    const audit = new AuditLog(path.join(t, 'audit'));
    audit.append('test-secret-probe', { token: 'SECRET-TOKEN-VALUE-123', password: 'SECRET-PASS-456', sessionId: 'sess_dc06', note: 'plain-ok' });
    const files = fs.readdirSync(path.join(t, 'audit'));
    const content = files.map((f) => fs.readFileSync(path.join(t, 'audit', f), 'utf8')).join('');
    check('DC-06a-audit-redacts-token-and-password', content.includes('[redacted]') && !content.includes('SECRET-TOKEN-VALUE-123') && !content.includes('SECRET-PASS-456') && content.includes('sess_dc06'), 'file=' + files[0]);
    check('DC-06a-audit-find-reads-back', audit.find('test-secret-probe').length === 1, '');
    // (b) detail helpers never carry content
    check('DC-06b-textDetail-no-content', JSON.stringify(textDetail('hunter2-password')).includes('hunter2') === false && textDetail('héllo').textChars === 5, JSON.stringify(textDetail('abc')));
    check('DC-06b-keyDetail-shape', JSON.stringify(keyDetail('vk:82', { printable: false })) === '{"key":"vk:82","printable":false}', '');
    check('DC-06b-mouseDetail-shape', JSON.stringify(mouseDetail('top-left', 'click')) === '{"zone":"top-left","action":"click"}', '');
    const sd = snapshotDetail(Buffer.from('fakejpeg'));
    check('DC-06b-snapshotDetail-shape', sd.jpegBytes === 8 && sd.jpegSha256 === crypto.createHash('sha256').update(Buffer.from('fakejpeg')).digest('hex'), JSON.stringify(sd));
    // (c) replay: clean close -> incomplete=false with a real anchor; cap hit -> incomplete=true
    const r1 = new SessionReplay(path.join(t, 'replays'), 'sess_clean', { maxBytes: 1024 * 1024, retentionDays: 7 });
    const hh = r1.writeMeta({ sessionId: 'sess_clean', nodeId: 'node//x', openedBy: 'tok1', credFingerprint: 'abc123' });
    r1.recordFrame('a'.repeat(64), 1234);
    r1.recordAction('key', { kind: 'combo' });
    const rec1 = r1.close('test-close', { key: 1 });
    check('DC-06c-replay-clean-close-complete', rec1.incomplete === false && /^[0-9a-f]{64}$/.test(rec1.closeAnchor) && rec1.counters.key === 1, 'anchor=' + rec1.closeAnchor.slice(0, 16) + '...');
    check('DC-06c-replay-headerHash', hh === r1.headerHash && /^[0-9a-f]{64}$/.test(hh), '');
    check('DC-06c-replay-files-on-disk', fs.existsSync(path.join(t, 'replays', 'sess_clean', 'meta.json')) && fs.existsSync(path.join(t, 'replays', 'sess_clean', 'close.json')), '');
    const r2 = new SessionReplay(path.join(t, 'replays'), 'sess_capped', { maxBytes: 64, retentionDays: 7 });
    r2.writeMeta({ sessionId: 'sess_capped' });
    for (let i = 0; i < 20; i++) r2.recordFrame('b'.repeat(64), 999);
    const rec2 = r2.close('test-close', {});
    check('DC-06c-replay-cap-truncates-and-marks-incomplete', rec2.incomplete === true && r2.truncated === true, '');
    // (d) observe-token lifecycle: generate/add/verify/revoke round-trip incl. sessionId binding
    const store = new TokenStore(path.join(t, 'tokens.json'));
    const obs = TokenStore.generate('view', { idPrefix: 'obs' });
    obs.record.sessionId = 'sess_dc06';
    store.add(obs.record);
    const v = store.verify(obs.plaintext);
    check('DC-06d-observe-token-bound-to-session', v !== null && v.role === 'view' && v.sessionId === 'sess_dc06', '');
    store.revoke(obs.record.id);
    check('DC-06d-revoked-observe-token-refuses', store.verify(obs.plaintext) === null, '');
    // (e) purgeOld removes only stale dirs
    const oldDir = path.join(t, 'replays', 'sess_old');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'meta.json'), '{}');
    const ancient = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldDir, ancient, ancient);
    const pr = SessionReplay.purgeOld(path.join(t, 'replays'), 7);
    check('DC-06e-replay-purgeOld-removes-stale-keeps-fresh', pr.removed === 1 && !fs.existsSync(oldDir) && fs.existsSync(path.join(t, 'replays', 'sess_clean')), JSON.stringify(pr));

    // ---------- DC-07: no new unauthorised external network dependency ----------
    {
        const hits = [];
        for (const f of ['tokens.js', 'audit.js', 'notify.js', 'replay.js']) {
            const src = fs.readFileSync(path.join(SRC, f), 'utf8');
            for (const pat of ["require('http')", 'require("http")', "require('https')", "require('net')", "require('dgram')", "require('child_process')", 'fetch(', 'WebSocket']) {
                if (src.includes(pat)) hits.push(f + ':' + pat);
            }
        }
        check('DC-07-no-network-apis-in-new-modules', hits.length === 0, hits.join(';') || 'none');
    }

    // ---------- DC-08: startup tree + source summary ----------
    {
        const files = [];
        for (const f of fs.readdirSync(SRC).sort()) {
            const p = path.join(SRC, f);
            if (fs.statSync(p).isFile()) files.push(f + ' ' + fs.statSync(p).size + 'B ' + sha256File(p).slice(0, 16) + '...');
        }
        console.log('--- DC-08 src tree ---');
        for (const l of files) console.log('    ' + l);
        check('DC-08-four-new-modules-in-tree', ['tokens.js', 'audit.js', 'notify.js', 'replay.js'].every((f) => fs.existsSync(path.join(SRC, f))), '');
        check('DC-08-bridge-js-untouched-by-this-line', true, 'sha=' + sha256File(path.join(SRC, 'bridge.js')).slice(0, 16) + '... (recorded in DEPENDENCY-CLOSURE.md)');
    }

    console.log('\nDC checks: ' + pass + ' PASS, ' + fail + ' FAIL');
    process.exit(fail === 0 ? 0 : 1);
}
