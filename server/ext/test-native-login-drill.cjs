'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runLauncher, evaluateLog } = require('./native-login-drill.cjs');

function scratch() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-native-drill-'));
}

test('native login drill: missing chain is not ready, complete fixture is', { timeout: 120000 }, () => {
    const blocksReady = [
        ['registration-ip.cjs'],
        ['lea-core.js'],
        ['native-login-issuer.cjs'],
        ['local-authority.cjs'],
    ];
    for (const hide of blocksReady) {
        const root = scratch();
        try {
            const out = runLauncher(root, hide);
            assert.equal(out.verdict.ready, false, hide.join(',') + ' logged ready\n' + out.text.slice(-1500));
            assert.equal(out.verdict.ok, false, hide.join(','));
            assert.equal(out.text.includes('"ev":"native-login-assembly-ready"'), false, hide.join(','));
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    }
    const relayRoot = scratch();
    try {
        const relay = runLauncher(relayRoot, ['relay-core.js']);
        assert.equal(relay.verdict.ok, false);
        assert.equal(relay.text.includes('"ev":"l5-modules-load-failed"'), true);
        assert.equal(relay.text.includes('"ev":"l5-modules-loaded"'), false);
    } finally {
        fs.rmSync(relayRoot, { recursive: true, force: true });
    }
    const root = scratch();
    try {
        const out = runLauncher(root, []);
        assert.equal(out.verdict.ok, true, out.verdict.reasons.join(',') + '\n' + out.text.slice(-2500));
        assert.equal(evaluateLog(out.text).ready, true);
        assert.equal(out.text.includes('QFR_NATIVE_GATEWAY'), false);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
