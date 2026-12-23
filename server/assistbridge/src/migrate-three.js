'use strict';

// Production helper. Run from this checkout against the live token file.
// Not one of the 19 bridge process files. Do not copy it into $BRIDGE_SRC.
// Never prints a token plaintext, a sha256, or a plaintextHash.
// Secrets are not accepted on the command line.

const { TokenStore } = require('./tokens');
const { migrateCurrentComputer } = require('./bridge-grant');

function fail(code) {
    process.stdout.write(JSON.stringify({ ok: false, code: code || 'failed' }) + '\n');
    process.exit(1);
}

function take(flag) {
    const out = [];
    const argv = process.argv.slice(2);
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === flag && i + 1 < argv.length) out.push(argv[++i]);
    }
    return out;
}

function main() {
    const files = take('--file');
    if (files.length !== 1 || !files[0]) fail('bad-args');
    let store;
    try { store = new TokenStore(files[0]); }
    catch (e) { fail('persist-failed'); }
    if (process.argv.includes('--list')) {
        const records = store.inventory().map((r) => ({
            id: r.id,
            role: r.role,
            bound: r.bound === true,
            expiresAt: Number.isFinite(r.expiresAt) ? r.expiresAt : null,
            boundNodeId: r.bound === true ? r.boundNodeId : null,
        }));
        process.stdout.write(JSON.stringify({ ok: true, count: records.length, records }) + '\n');
        return;
    }
    const nodes = take('--node');
    const ttls = take('--ttl-ms');
    const counts = take('--expect-count');
    const ids = take('--id');
    if (nodes.length !== 1 || ttls.length !== 1 || counts.length !== 1) fail('bad-args');
    const ttlMs = Number(ttls[0]);
    const expectCount = Number(counts[0]);
    if (!Number.isFinite(ttlMs) || !Number.isInteger(expectCount)) fail('bad-args');
    const result = migrateCurrentComputer(store, {
        nodeId: nodes[0],
        ids,
        ttlMs,
        expectCount,
    });
    if (!result || result.ok !== true) fail(result && result.code);
    const out = {
        ok: true,
        code: 'migrated',
        ids: result.ids,
        expiresAt: result.expiresAt,
        nodeId: result.nodeId,
    };
    const text = JSON.stringify(out);
    if (text.includes('plaintextHash') || /[0-9a-f]{64}/.test(text)) fail('refused-output');
    process.stdout.write(text + '\n');
}

try { main(); }
catch (e) { fail(e && e.code ? String(e.code) : 'failed'); }
