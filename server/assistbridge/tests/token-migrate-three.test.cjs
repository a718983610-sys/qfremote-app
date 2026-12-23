'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { TokenStore } = require('../src/tokens');
const { decideOpenGrant, migrateIssuedToken, migrateCurrentComputer } = require('../src/bridge-grant');

const NODE = 'node//TESTNODE12345678';
const OTHER = 'node//OTHERNODE12345678';
const DAY = 24 * 60 * 60 * 1000;
const TTL = 7 * DAY;

function tmpFile() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-mig3-'));
    return path.join(dir, 'tokens.json');
}

function addRole(store, role) {
    const made = TokenStore.generate(role);
    store.add(made.record);
    return made;
}

function bytes(file) {
    return fs.readFileSync(file);
}

test('three assistants survive reload with node and expiry; a fourth stays unbound', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const a = addRole(store, 'assistant');
    const b = addRole(store, 'assistant');
    const c = addRole(store, 'assistant');
    const d = addRole(store, 'assistant');
    const now = Date.now();
    const moved = migrateCurrentComputer(store, {
        nodeId: NODE, ids: [a.record.id, b.record.id, c.record.id], ttlMs: TTL, now, expectCount: 4,
    });
    assert.equal(moved.ok, true);
    assert.equal(moved.code, 'migrated');
    const dumped = JSON.stringify(moved);
    for (const made of [a, b, c, d]) {
        assert.equal(dumped.includes(made.plaintext), false);
        assert.equal(bytes(file).includes(Buffer.from(made.plaintext)), false);
    }
    assert.equal(dumped.includes('plaintextHash'), false);
    const reloaded = new TokenStore(file);
    for (const made of [a, b, c]) {
        const seen = reloaded.findById(made.record.id);
        assert.equal(seen.boundNodeId, NODE);
        assert.equal(seen.expiresAt, now + TTL);
        assert.equal(decideOpenGrant(seen, { nodeId: NODE, now }).allow, true);
        assert.equal(decideOpenGrant(seen, { nodeId: OTHER, now }).code, 'token-device-mismatch');
        const raw = JSON.stringify(reloaded.inventory().find((r) => r.id === made.record.id));
        assert.equal(raw.includes('plaintextHash'), false);
        assert.equal(raw.includes(made.plaintext), false);
    }
    const fourth = reloaded.findById(d.record.id);
    assert.equal(fourth.boundNodeId, undefined);
    assert.equal(decideOpenGrant(fourth, { nodeId: NODE, now }).status, 403);
    assert.equal(decideOpenGrant(fourth, { nodeId: NODE, now }).code, 'token-unbound');
});

test('a view id changes nothing', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const a = addRole(store, 'assistant');
    const b = addRole(store, 'assistant');
    const v = addRole(store, 'view');
    const before = bytes(file);
    const moved = migrateCurrentComputer(store, {
        nodeId: NODE, ids: [a.record.id, v.record.id, b.record.id], ttlMs: TTL, expectCount: 3,
    });
    assert.equal(moved.ok, false);
    assert.equal(moved.code, 'view-untouched');
    assert.deepEqual(bytes(file), before);
    for (const made of [a, b, v]) assert.equal(store.findById(made.record.id).boundNodeId, undefined);
});

test('two or four ids are refused', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const ids = [0, 1, 2, 3].map(() => addRole(store, 'assistant').record.id);
    const before = bytes(file);
    const two = migrateCurrentComputer(store, { nodeId: NODE, ids: ids.slice(0, 2), ttlMs: TTL, expectCount: 4 });
    const four = migrateCurrentComputer(store, { nodeId: NODE, ids, ttlMs: TTL, expectCount: 4 });
    assert.equal(two.code, 'not-three');
    assert.equal(four.code, 'not-three');
    assert.deepEqual(bytes(file), before);
});

test('duplicate ids are refused', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const a = addRole(store, 'assistant');
    const b = addRole(store, 'assistant');
    const before = bytes(file);
    const moved = migrateCurrentComputer(store, {
        nodeId: NODE, ids: [a.record.id, a.record.id, b.record.id], ttlMs: TTL, expectCount: 2,
    });
    assert.equal(moved.code, 'duplicate-id');
    assert.deepEqual(bytes(file), before);
    assert.equal(store.findById(a.record.id).boundNodeId, undefined);
});

test('eight-day ttl is refused', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const ids = [0, 1, 2].map(() => addRole(store, 'assistant').record.id);
    const before = bytes(file);
    const moved = migrateCurrentComputer(store, { nodeId: NODE, ids, ttlMs: 8 * DAY, expectCount: 3 });
    assert.equal(moved.code, 'bad-ttl');
    assert.deepEqual(bytes(file), before);
});

test('a bad node id is refused', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const ids = [0, 1, 2].map(() => addRole(store, 'assistant').record.id);
    const before = bytes(file);
    const moved = migrateCurrentComputer(store, { nodeId: 'laptop', ids, ttlMs: TTL, expectCount: 3 });
    assert.equal(moved.code, 'bad-nodeId');
    assert.deepEqual(bytes(file), before);
});

test('memory-only migration does not pretend the tokens are bound', () => {
    const store = new TokenStore(null);
    const ids = [0, 1, 2].map(() => addRole(store, 'assistant').record.id);
    const moved = migrateCurrentComputer(store, { nodeId: NODE, ids, ttlMs: TTL });
    assert.equal(moved.ok, false);
    assert.equal(moved.code, 'persist-failed');
    for (const id of ids) {
        assert.equal(store.findById(id).boundNodeId, undefined);
        assert.equal(decideOpenGrant(store.findById(id), { nodeId: NODE }).code, 'token-unbound');
    }
});

test('a blocked token path leaves memory unbound', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-mig3-block-'));
    const blocker = path.join(dir, 'blocker');
    fs.writeFileSync(blocker, 'not-a-directory');
    const store = new TokenStore(path.join(blocker, 'tokens.json'));
    const ids = [0, 1, 2].map(() => addRole(store, 'assistant').record.id);
    const moved = migrateCurrentComputer(store, { nodeId: NODE, ids, ttlMs: TTL });
    assert.equal(moved.code, 'persist-failed');
    for (const id of ids) assert.equal(store.findById(id).boundNodeId, undefined);
});

test('already bound elsewhere rolls the other two back', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const a = addRole(store, 'assistant');
    const b = addRole(store, 'assistant');
    const c = addRole(store, 'assistant');
    const first = migrateIssuedToken(store, { id: a.record.id, nodeId: OTHER });
    assert.equal(first.ok, true);
    const before = bytes(file);
    const moved = migrateCurrentComputer(store, {
        nodeId: NODE, ids: [a.record.id, b.record.id, c.record.id], ttlMs: TTL, expectCount: 3,
    });
    assert.equal(moved.code, 'already-bound-elsewhere');
    assert.deepEqual(bytes(file), before);
    assert.equal(store.findById(a.record.id).boundNodeId, OTHER);
    assert.equal(store.findById(a.record.id).expiresAt, undefined);
    assert.equal(store.findById(b.record.id).boundNodeId, undefined);
    assert.equal(store.findById(c.record.id).boundNodeId, undefined);
});

test('single-id migrateIssuedToken still does not set expiry', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const a = addRole(store, 'assistant');
    const moved = migrateIssuedToken(store, { id: a.record.id, nodeId: NODE });
    assert.equal(moved.ok, true);
    assert.equal(store.findById(a.record.id).expiresAt, undefined);
    assert.equal(new TokenStore(file).findById(a.record.id).expiresAt, undefined);
});

test('after expiry the open is 401 token-expired', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const ids = [0, 1, 2].map(() => addRole(store, 'assistant').record.id);
    const now = 1_700_000_000_000;
    const moved = migrateCurrentComputer(store, { nodeId: NODE, ids, ttlMs: TTL, now, expectCount: 3 });
    assert.equal(moved.ok, true);
    const seen = store.findById(ids[0]);
    const expired = decideOpenGrant(seen, { nodeId: NODE, now: now + TTL });
    assert.equal(expired.status, 401);
    assert.equal(expired.code, 'token-expired');
    assert.equal(decideOpenGrant(seen, { nodeId: NODE, now: now + TTL - 1 }).allow, true);
});

test('expect-count mismatch writes nothing', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const ids = [0, 1, 2].map(() => addRole(store, 'assistant').record.id);
    const before = bytes(file);
    const moved = migrateCurrentComputer(store, { nodeId: NODE, ids, ttlMs: TTL, expectCount: 171 });
    assert.equal(moved.code, 'count-mismatch');
    assert.deepEqual(bytes(file), before);
    for (const id of ids) assert.equal(store.findById(id).boundNodeId, undefined);
});

test('a failed read-back restores the previous file and unbinds memory', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const ids = [0, 1, 2].map(() => addRole(store, 'assistant').record.id);
    const before = bytes(file);
    store._readConfirmedFile = () => { throw new Error('short-read'); };
    const moved = migrateCurrentComputer(store, { nodeId: NODE, ids, ttlMs: TTL, expectCount: 3 });
    assert.equal(moved.ok, false);
    assert.equal(moved.code, 'persist-failed');
    assert.deepEqual(bytes(file), before);
    for (const id of ids) {
        assert.equal(store.findById(id).boundNodeId, undefined);
        assert.equal(store.findById(id).expiresAt, undefined);
    }
    const again = new TokenStore(file);
    for (const id of ids) assert.equal(again.findById(id).boundNodeId, undefined);
});

test('the cli prints no plaintext and no plaintextHash', () => {
    const file = tmpFile();
    const store = new TokenStore(file);
    const made = [0, 1, 2, 3].map(() => addRole(store, 'assistant'));
    const cli = path.join(__dirname, '../src/migrate-three.js');
    const ids = made.slice(0, 3).map((m) => m.record.id);
    const listed = spawnSync(process.execPath, [cli, '--list', '--file', file], { encoding: 'utf8' });
    assert.equal(listed.status, 0);
    const list = JSON.parse(listed.stdout);
    assert.equal(list.count, 4);
    assert.equal(listed.stdout.includes('plaintextHash'), false);
    for (const m of made) assert.equal(listed.stdout.includes(m.plaintext), false);
    const argv = [cli, '--file', file, '--node', NODE, '--ttl-ms', String(TTL), '--expect-count', '999', '--id', ids[0], '--id', ids[1], '--id', ids[2]];
    for (const m of made) assert.equal(argv.some((part) => part.includes(m.plaintext)), false);
    const before = bytes(file);
    const mismatch = spawnSync(process.execPath, argv, { encoding: 'utf8' });
    assert.notEqual(mismatch.status, 0);
    assert.equal(JSON.parse(mismatch.stdout).code, 'count-mismatch');
    assert.equal(mismatch.stdout.includes('plaintextHash'), false);
    for (const m of made) assert.equal(mismatch.stdout.includes(m.plaintext), false);
    assert.deepEqual(bytes(file), before);
    const okArgs = [cli, '--file', file, '--node', NODE, '--ttl-ms', String(TTL), '--expect-count', '4', '--id', ids[0], '--id', ids[1], '--id', ids[2]];
    const ok = spawnSync(process.execPath, okArgs, { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const body = JSON.parse(ok.stdout);
    assert.equal(body.ok, true);
    assert.equal(body.code, 'migrated');
    assert.deepEqual(body.ids, ids);
    assert.equal(ok.stdout.includes('plaintextHash'), false);
    for (const m of made) assert.equal(ok.stdout.includes(m.plaintext), false);
    assert.equal(bytes(file).includes(Buffer.from(made[3].plaintext)), false);
    assert.equal(new TokenStore(file).findById(made[3].record.id).boundNodeId, undefined);
});

function liveHash(plain) {
    return crypto.createHash('sha256').update(plain).digest('hex');
}

function writeLive(file, rows, extra) {
    const doc = { source: 'live-shape', ...(extra || {}), tokens: rows };
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
}

test('a 174-row tokens/sha256 file binds three assistants and a changed count writes nothing', () => {
    const file = tmpFile();
    const assistants = [0, 1, 2].map((i) => ({ id: 'asst_' + i, role: 'assistant', plain: 'secret-asst-' + i + '-not-real' }));
    const owner = { id: 'owner_0', role: 'owner', plain: 'secret-owner-not-real' };
    const views = [];
    for (let i = 0; i < 170; i++) views.push({ id: 'view_' + i, role: 'view', plain: 'secret-view-' + i + '-not-real' });
    const all = assistants.concat([owner], views);
    assert.equal(all.length, 174);
    const rows = all.map((row) => ({ id: row.id, role: row.role, sha256: liveHash(row.plain), note: 'keep-' + row.role }));
    writeLive(file, rows);
    const before = bytes(file);
    const store = new TokenStore(file);
    assert.equal(store.count(), 174);
    assert.equal(store.diskCount(), 174);
    const ids = assistants.map((row) => row.id);
    for (const expectCount of [171, 173, 175]) {
        const moved = migrateCurrentComputer(store, { nodeId: NODE, ids, ttlMs: TTL, expectCount });
        assert.equal(moved.code, 'count-mismatch');
        assert.deepEqual(bytes(file), before);
        for (const id of ids) assert.equal(store.findById(id).boundNodeId, undefined);
    }
    const grown = JSON.parse(fs.readFileSync(file, 'utf8'));
    grown.tokens.push({ id: 'view_extra', role: 'view', sha256: liveHash('secret-extra-not-real'), note: 'keep-view' });
    fs.writeFileSync(file, JSON.stringify(grown, null, 2) + '\n');
    const grownBytes = bytes(file);
    const storeGrown = new TokenStore(file);
    assert.equal(storeGrown.count(), 175);
    assert.equal(storeGrown.diskCount(), 175);
    const grew = migrateCurrentComputer(storeGrown, { nodeId: NODE, ids, ttlMs: TTL, expectCount: 174 });
    assert.equal(grew.code, 'count-mismatch');
    assert.deepEqual(bytes(file), grownBytes);
    fs.writeFileSync(file, before);
    const now = Date.now();
    const live = new TokenStore(file);
    const moved = migrateCurrentComputer(live, { nodeId: NODE, ids, ttlMs: TTL, now, expectCount: 174 });
    assert.equal(moved.ok, true);
    assert.equal(moved.code, 'migrated');
    assert.equal(JSON.stringify(moved).includes('plaintextHash'), false);
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text.includes('plaintextHash'), false);
    for (const row of all) assert.equal(text.includes(row.plain), false);
    const parsed = JSON.parse(text);
    assert.equal(parsed.source, 'live-shape');
    assert.equal(parsed.records, undefined);
    assert.equal(parsed.tokens.length, 174);
    for (const row of parsed.tokens) {
        assert.equal(typeof row.sha256, 'string');
        assert.equal(Object.prototype.hasOwnProperty.call(row, 'plaintextHash'), false);
        assert.equal(typeof row.note, 'string');
    }
    const reloaded = new TokenStore(file);
    for (const row of assistants) {
        const seen = reloaded.findById(row.id);
        assert.equal(seen.boundNodeId, NODE);
        assert.equal(seen.expiresAt, now + TTL);
        const verified = reloaded.verify(row.plain);
        assert.equal(verified && verified.id, row.id);
        assert.equal(JSON.stringify(verified).includes(row.plain), false);
    }
    assert.equal(reloaded.findById(owner.id).boundNodeId, undefined);
    assert.equal(reloaded.findById(owner.id).expiresAt, undefined);
    for (const row of views) {
        const seen = reloaded.findById(row.id);
        assert.equal(seen.boundNodeId, undefined);
        assert.equal(seen.expiresAt, undefined);
    }
    const cli = path.join(__dirname, '../src/migrate-three.js');
    const listed = spawnSync(process.execPath, [cli, '--list', '--file', file], { encoding: 'utf8' });
    assert.equal(listed.status, 0, listed.stdout + listed.stderr);
    assert.equal(JSON.parse(listed.stdout).count, 174);
    assert.equal(listed.stdout.includes('plaintextHash'), false);
    assert.equal(/[0-9a-f]{64}/.test(listed.stdout), false);
    for (const row of all) assert.equal(listed.stdout.includes(row.plain), false);
});

test('a live file with a bad sha256 or a failed read-back is left byte-identical', () => {
    const file = tmpFile();
    const ids = ['asst_0', 'asst_1', 'asst_2'];
    const rows = ids.map((id, i) => ({ id, role: 'assistant', sha256: liveHash('secret-bad-' + i), note: 'keep' }));
    rows.push({ id: 'view_bad', role: 'view', sha256: 'not-a-hash', note: 'keep' });
    for (let i = 0; i < 170; i++) rows.push({ id: 'view_' + i, role: 'view', sha256: liveHash('secret-pad-' + i), note: 'keep' });
    writeLive(file, rows);
    assert.equal(rows.length, 174);
    const before = bytes(file);
    const store = new TokenStore(file);
    assert.equal(store.diskCount(), 174);
    assert.notEqual(store.count(), store.diskCount());
    const moved = migrateCurrentComputer(store, { nodeId: NODE, ids, ttlMs: TTL, expectCount: 174 });
    assert.equal(moved.code, 'count-mismatch');
    assert.deepEqual(bytes(file), before);
    const clean = tmpFile();
    const good = ids.map((id, i) => ({ id, role: 'assistant', sha256: liveHash('secret-good-' + i), note: 'keep' }));
    writeLive(clean, good);
    const intact = bytes(clean);
    const again = new TokenStore(clean);
    again._readConfirmedFile = () => { throw new Error('short-read'); };
    const failed = migrateCurrentComputer(again, { nodeId: NODE, ids, ttlMs: TTL, expectCount: 3 });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'persist-failed');
    assert.deepEqual(bytes(clean), intact);
    const reread = new TokenStore(clean);
    for (const id of ids) {
        assert.equal(reread.findById(id).boundNodeId, undefined);
        assert.equal(again.findById(id).boundNodeId, undefined);
    }
    const text = fs.readFileSync(clean, 'utf8');
    assert.equal(text.includes('plaintextHash'), false);
    assert.equal(JSON.parse(text).tokens.length, 3);
});
