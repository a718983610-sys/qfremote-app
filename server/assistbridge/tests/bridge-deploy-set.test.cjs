'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const srcDir = path.resolve(__dirname, '../src');
const docPath = path.resolve(__dirname, '../../../docs/qf30-bot/12-bridge-finish.md');

function localClosure(file, seen = new Set()) {
    const base = path.basename(file);
    if (seen.has(base)) return [];
    seen.add(base);
    const text = fs.readFileSync(file, 'utf8');
    const names = [];
    const re = /require\(\s*['"]\.\/([^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(text))) {
        let name = m[1];
        if (!name.endsWith('.js')) name += '.js';
        names.push(name);
    }
    // Worker entry points are runtime dependencies too; require() closure
    // alone would silently omit the compositor's separate execution file.
    for (const match of text.matchAll(/new Worker\(join\(__dirname,\s*['"]([^'"]+)['"]\)/g)) names.push(match[1]);
    const out = [base];
    for (const name of names) out.push(...localClosure(path.join(path.dirname(file), name), seen));
    return out;
}

test('bridge.js closure is complete and the deploy doc names each one', () => {
    const names = localClosure(path.join(srcDir, 'bridge.js')).sort();
    const expected = [
        'ai-fast-routes.js',
        'audit.js',
        'bridge-grant.js',
        'bridge.js',
        'config.js',
        'connect-session.js',
        'direct-lane.js',
        'fast-lane-gate.js',
        'fast-session.js',
        'frame-assembler.js',
        'frame-plane.js',
        'input-wheel.js',
        'kvm.js',
        'mc-session.js',
        'notify.js',
        'open-failure.js',
        'replay.js',
        'session-channels.js',
        'session-queue.js',
        'snapshot-composite.js',
        'snapshot-worker.js',
        'stream-bridge.js',
        'tokens.js',
        'video-pacer.js',
        'ws-client.js',
    ];
    assert.deepEqual(names, expected);
    assert.equal(names.includes('ack-budget.js'), false);
    assert.equal(names.includes('migrate-three.js'), false);
    const doc = fs.readFileSync(docPath, 'utf8');
    for (const name of expected) {
        const marker = 'server/assistbridge/src/' + name;
        const idx = doc.indexOf(marker);
        assert.ok(idx >= 0, marker);
        assert.match(doc.slice(idx, idx + 220), /覆盖|新增/, name);
    }
    // ai-fast-routes requires the product-session channel policy at runtime.
    // These files live one directory above the bridge source and must be
    // part of the same deploy set.
    for (const name of ['channel-choice.cjs', 'channel-open.cjs','lea-bridge-grant.cjs']) {
        const marker = 'server/product-session/' + name;
        const idx = doc.indexOf(marker);
        assert.ok(idx >= 0, marker);
        assert.match(doc.slice(idx, idx + 220), /覆盖|新增/, name);
    }
    const direct = doc.indexOf('server/assistbridge/src/direct-lane.js');
    assert.match(doc.slice(direct, direct + 220), /新增/);
    assert.match(doc, /\/opt\/qfremote-ext\/product-session\/api-key-desk\.cjs/);
    const helper = doc.indexOf('product-session-path.js');
    assert.ok(helper >= 0);
    assert.match(doc.slice(helper, helper + 180), /新增/);
    assert.match(doc, /不要整页覆盖/);
    assert.match(doc, /website\/official\/index\.html/);
    assert.match(doc, /qfremote-register/);
    assert.match(doc, /登录垫片/);
    assert.match(doc, /好友/);
    assert.match(doc, /不设 `QFEXT_ACCOUNT_DELETE_EXECUTE=1`/);
});
