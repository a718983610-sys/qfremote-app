'use strict';
// Gate3: mcBase 可配置（仅 https 回环，非法回落默认 8443）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig, isValidMcBase, sanitizeMcBase, DEFAULT_MC_BASE, DEFAULTS } = require('../src/config');
const { Bridge } = require('../src/bridge');

test('mcBase accepts only https loopback with an explicit port', () => {
    for (const ok of ['https://127.0.0.1:8443', 'https://127.0.0.1:9443',
        'https://localhost:8443', 'https://localhost:1', 'https://127.0.0.1:65535']) {
        assert.equal(isValidMcBase(ok), true, ok);
        assert.equal(sanitizeMcBase(ok), ok);
    }
    for (const bad of ['http://127.0.0.1:8443', 'https://127.0.0.1', 'https://localhost',
        'https://example.com:8443', 'https://127.0.0.2:8443', 'https://[::1]:8443',
        'https://127.0.0.1:0', 'https://127.0.0.1:65536', 'https://127.0.0.1:99999',
        'https://127.0.0.1:08443', 'https://127.0.0.1:8443/', 'https://127.0.0.1:8443/path',
        'https://user@127.0.0.1:8443', 'https://127.0.0.1:8443?x=1', '', null, undefined, 8443, {}]) {
        assert.equal(isValidMcBase(bad), false, JSON.stringify(bad));
        assert.equal(sanitizeMcBase(bad), DEFAULT_MC_BASE, JSON.stringify(bad));
    }
    assert.equal(DEFAULT_MC_BASE, 'https://127.0.0.1:8443');
    assert.equal(DEFAULTS.mcBase, DEFAULT_MC_BASE);
});

test('loadConfig keeps a valid mcBase and falls back on an illegal one', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-mcbase-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'bridge-config.json');
    const prev = process.env.BRIDGE_CONFIG;
    process.env.BRIDGE_CONFIG = file;
    t.after(() => { if (prev === undefined) delete process.env.BRIDGE_CONFIG; else process.env.BRIDGE_CONFIG = prev; });
    fs.writeFileSync(file, JSON.stringify({ mcBase: 'https://localhost:9443' }));
    assert.equal(loadConfig().mcBase, 'https://localhost:9443');
    fs.writeFileSync(file, JSON.stringify({ mcBase: 'https://evil.example:8443' }));
    assert.equal(loadConfig().mcBase, DEFAULT_MC_BASE);
    fs.writeFileSync(file, JSON.stringify({}));
    assert.equal(loadConfig().mcBase, DEFAULT_MC_BASE);
});

test('Bridge sanitizes a hand-built cfg mcBase the same way', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-mcbase-bridge-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const make = (extra) => new Bridge({
        tokensPath: path.join(dir, 'tokens.json'), auditDir: path.join(dir, 'audit'),
        outboxPath: path.join(dir, 'outbox.jsonl'), acksPath: path.join(dir, 'acks.jsonl'),
        sockPath: path.join(dir, 'bridge.sock'), tcpPort: 0,
        coolingPath: path.join(dir, 'COOLING'), disabledPath: path.join(dir, 'DISABLED'),
        replayDir: path.join(dir, 'replay'), configPath: path.join(dir, 'bridge-config.json'),
        ...extra,
    });
    assert.equal(make({}).cfg.mcBase, DEFAULT_MC_BASE);
    assert.equal(make({ mcBase: 'https://localhost:9443' }).cfg.mcBase, 'https://localhost:9443');
    assert.equal(make({ mcBase: 'http://127.0.0.1:8443' }).cfg.mcBase, DEFAULT_MC_BASE);
    assert.equal(make({ mcBase: 'https://example.com:8443' }).cfg.mcBase, DEFAULT_MC_BASE);
});
