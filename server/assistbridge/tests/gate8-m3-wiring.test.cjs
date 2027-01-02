'use strict';
// Gate-8 M3 wiring: bridge HTTP routes -> QfcoreChannel, and the
// legacy-dial guard honouring config.transport (not only env).
// All channels are local fakes; nothing dials a real device or relay.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { Bridge } = require('../src/bridge');
const { TokenStore } = require('../src/tokens');
const { assertLegacyAllowed, setConfiguredTransport } = require('../src/qfcore-channel');
const mc = require('../src/mc-session');

const NODE = 'node//TESTNODE12345678';

afterEach(() => { setConfiguredTransport(null); delete process.env.QFR_BRIDGE_TRANSPORT; });

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-gate8-m3-')); }
function mockRes() {
    return {
        status: 0, body: null,
        writeHead(code) { this.status = code; },
        end(raw) { try { this.body = JSON.parse(raw); } catch (e) { this.body = null; } },
    };
}
function mockReq(method, url, token, body) {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = Readable.from([Buffer.from(raw)]);
    req.method = method; req.url = url;
    req.headers = token ? { authorization: 'Bearer ' + token } : {};
    return req;
}
async function call(bridge, method, url, token, body) {
    const res = mockRes();
    await bridge._handle(mockReq(method, url, token, body), res);
    return res;
}
function makeBridge(dir, extra = {}, deps = {}) {
    return new Bridge({
        tokensPath: path.join(dir, 'tokens.json'), auditDir: path.join(dir, 'audit'),
        outboxPath: path.join(dir, 'outbox.jsonl'), acksPath: path.join(dir, 'acks.jsonl'),
        sockPath: path.join(dir, 'bridge.sock'), tcpPort: 0, whitelist: [NODE],
        coolingPath: path.join(dir, 'COOLING'), disabledPath: path.join(dir, 'DISABLED'),
        replayDir: path.join(dir, 'replay'), configPath: path.join(dir, 'bridge-config.json'),
        secretStorePath: path.join(dir, 'secret.json'),
        ...extra,
    }, deps);
}
function issue(bridge, bound) {
    const made = TokenStore.generate('assistant', { boundNodeId: bound, expiresAt: Date.now() + 3600000 });
    bridge.tokens.add(made.record);
    return made.plaintext;
}
function fakeChannel(overrides = {}) {
    const calls = [];
    return {
        calls, server: '127.0.0.1:19443',
        async listDevices() { calls.push(['listDevices']); return [{ id: 'dev-1', name: 'box', platform: 'linux', online: true }]; },
        async connectFrames(device, frames) { calls.push(['connectFrames', device, frames]); return { device, generation: '3', frames, framesDecoded: frames, keyframes: 1, gaps: 0 }; },
        async input(device, events) { calls.push(['input', device, events]); return { events: events.length, acked: events.length, line: 'input acked=' + events.length }; },
        async clipboardGet(device) { calls.push(['clipboardGet', device]); return 'hello-clip'; },
        async clipboardSet(device, text) { calls.push(['clipboardSet', device, text]); return 'clip-set ok'; },
        async filePut(device, local, remote) { calls.push(['filePut', device, local, remote]); return { line: 'put ok' }; },
        async fileGet(device, remote, local) { calls.push(['fileGet', device, remote, local]); return { bytes: 42, line: 'get ok' }; },
        ...overrides,
    };
}

test('guard: config-only qfcore refuses legacy dials (env unset)', async () => {
    assert.doesNotThrow(() => assertLegacyAllowed({}, { transport: 'legacy' }));
    assert.throws(() => assertLegacyAllowed({}, { transport: 'qfcore' }), /LEGACY_TRANSPORT_DISABLED/);
    await assert.rejects(() => mc.login('u', 'p', { config: { transport: 'qfcore' } }), /LEGACY_TRANSPORT_DISABLED/);
    await assert.rejects(() => mc.connectControl('c', { config: { transport: 'qfcore' } }), /LEGACY_TRANSPORT_DISABLED/);
    await assert.rejects(() => mc.connectRelay('c', 'n', 't', 'a', { config: { transport: 'qfcore' } }), /LEGACY_TRANSPORT_DISABLED/);
});

test('guard: Bridge registering config transport blocks mc-session with no config arg', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir, { transport: 'qfcore' }, { qfcoreChannel: fakeChannel() });
    assert.strictEqual(bridge.transport, 'qfcore');
    await assert.rejects(() => mc.login('u', 'p'), /LEGACY_TRANSPORT_DISABLED/);
    await assert.rejects(() => mc.connectControl('c'), /LEGACY_TRANSPORT_DISABLED/);
    await assert.rejects(() => mc.connectRelay('c', 'n', 't', 'a'), /LEGACY_TRANSPORT_DISABLED/);
});

test('qfcore routes: status/devices/open/snapshot/input/clipboard/file/close via channel', async () => {
    const dir = tmpDir();
    const ch = fakeChannel();
    const bridge = makeBridge(dir, { transport: 'qfcore' }, { qfcoreChannel: ch });
    const token = issue(bridge, 'dev-1');

    let r = await call(bridge, 'GET', '/status', token);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.transport, 'qfcore');
    assert.strictEqual(r.body.state, 'idle');
    assert.strictEqual(r.body.qfcore.configured, true);

    r = await call(bridge, 'GET', '/devices', token);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.devices.map((d) => d.id), ['dev-1']);

    r = await call(bridge, 'POST', '/session/open', token, { deviceId: 'dev-1', frames: 2 });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.transport, 'qfcore');
    assert.strictEqual(r.body.state, 'live');
    const sid = r.body.sessionId;
    assert.ok(sid);
    assert.deepStrictEqual(ch.calls.slice(1), [['listDevices'], ['connectFrames', 'dev-1', 2]]);

    r = await call(bridge, 'GET', '/session/' + sid + '/snapshot?frames=3', token);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.frames, 3);
    assert.strictEqual(r.body.image, null);

    r = await call(bridge, 'POST', '/session/' + sid + '/mouse', token, { action: 'click', x: 10, y: 20, button: 'right' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    r = await call(bridge, 'POST', '/session/' + sid + '/key', token, { key: 'Enter' });
    assert.strictEqual(r.status, 200);
    r = await call(bridge, 'POST', '/session/' + sid + '/text', token, { text: 'hi' });
    assert.strictEqual(r.status, 200);
    r = await call(bridge, 'POST', '/session/' + sid + '/batch', token,
        { events: [{ type: 'move', x: 1, y: 2 }, { type: 'wheel', dx: 0, dy: -1 }] });
    assert.strictEqual(r.status, 200);
    const inputs = ch.calls.filter((c) => c[0] === 'input').map((c) => c[2]);
    assert.deepStrictEqual(inputs, [
        [{ type: 'click', button: 'right', x: 10, y: 20 }],
        [{ type: 'key', key: 'Enter' }],
        [{ type: 'text', text: 'hi' }],
        [{ type: 'move', x: 1, y: 2 }, { type: 'wheel', dx: 0, dy: -1 }],
    ]);

    r = await call(bridge, 'GET', '/session/' + sid + '/clipboard', token);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.text, 'hello-clip');
    r = await call(bridge, 'POST', '/session/' + sid + '/clipboard', token, { text: 'set-me' });
    assert.strictEqual(r.status, 200);

    r = await call(bridge, 'POST', '/session/' + sid + '/file', token, { op: 'put', local: '/tmp/a.bin', remote: 'a.bin' });
    assert.strictEqual(r.status, 200);
    r = await call(bridge, 'POST', '/session/' + sid + '/file', token, { op: 'get', local: '/tmp/b.bin', remote: 'b.bin' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.bytes, 42);

    r = await call(bridge, 'GET', '/session/' + sid + '/status', token);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.deviceId, 'dev-1');

    r = await call(bridge, 'POST', '/session/' + sid + '/close', token, {});
    assert.strictEqual(r.status, 200);
    assert.strictEqual(bridge.session, null);
    r = await call(bridge, 'GET', '/status', token);
    assert.strictEqual(r.body.state, 'idle');
});

test('qfcore routes: unsupported shapes are honest 501, never legacy', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir, { transport: 'qfcore' }, { qfcoreChannel: fakeChannel() });
    const token = issue(bridge, 'dev-1');
    const open = await call(bridge, 'POST', '/session/open', token, { deviceId: 'dev-1' });
    const sid = open.body.sessionId;
    for (const [method, url, body] of [
        ['POST', '/session/' + sid + '/drag', {}],
        ['POST', '/session/' + sid + '/audio/negotiate', {}],
        ['POST', '/session/' + sid + '/lease', {}],
        ['GET', '/observe/' + sid + '/stream', undefined],
        ['POST', '/session/' + sid + '/mouse', { action: 'down', x: 1, y: 1 }],
        ['POST', '/session/' + sid + '/key', { kind: 'tap', vk: 13 }],
        ['POST', '/session/' + sid + '/file', { seq: 0, payloadBase64: 'AA==' }],
    ]) {
        const r = await call(bridge, method, url, token, body);
        assert.strictEqual(r.status, 501, method + ' ' + url + ' -> ' + JSON.stringify(r.body));
        assert.strictEqual(r.body.error, 'qfcore-route-unsupported');
        assert.strictEqual(r.body.transport, 'qfcore');
    }
});

test('qfcore failure is honest 502 and creates no session (no fallback)', async () => {
    const dir = tmpDir();
    const boom = Object.assign(new Error('QFCORE_CONTROLLER_FAILED: connect exit=1 HandshakeTimeout'),
        { code: 'QFCORE_CONTROLLER_FAILED' });
    const ch = fakeChannel({ async connectFrames() { throw boom; } });
    const bridge = makeBridge(dir, { transport: 'qfcore' }, { qfcoreChannel: ch });
    const token = issue(bridge, 'dev-1');
    const r = await call(bridge, 'POST', '/session/open', token, { deviceId: 'dev-1' });
    assert.strictEqual(r.status, 502);
    assert.strictEqual(r.body.error, 'qfcore-failed');
    assert.strictEqual(r.body.code, 'QFCORE_CONTROLLER_FAILED');
    assert.strictEqual(bridge.session, null);
});

test('qfcore misconfigured: routes 502 qfcore-not-configured, status shows error', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir, { transport: 'qfcore', qfcoreControllerBin: '' });
    const token = issue(bridge, 'dev-1');
    let r = await call(bridge, 'GET', '/status', token);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.qfcore.configured, false);
    assert.match(r.body.qfcore.error, /controllerBin/);
    r = await call(bridge, 'GET', '/devices', token);
    assert.strictEqual(r.status, 502);
    assert.strictEqual(r.body.error, 'qfcore-not-configured');
    r = await call(bridge, 'POST', '/session/open', token, { deviceId: 'dev-1' });
    assert.strictEqual(r.status, 502);
    assert.strictEqual(bridge.session, null);
});

test('qfcore open enforces token device binding', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir, { transport: 'qfcore' }, { qfcoreChannel: fakeChannel() });
    const token = issue(bridge, 'dev-other');
    const r = await call(bridge, 'POST', '/session/open', token, { deviceId: 'dev-1' });
    assert.strictEqual(r.status, 403);
    assert.strictEqual(r.body.error, 'token-device-mismatch');
    assert.strictEqual(bridge.session, null);
});

test('legacy default unchanged: no qfcore routes, open still legacy-shaped', async () => {
    const dir = tmpDir();
    const bridge = makeBridge(dir, {});
    assert.strictEqual(bridge.transport, 'legacy');
    const token = issue(bridge, NODE);
    let r = await call(bridge, 'GET', '/devices', token);
    assert.strictEqual(r.status, 404);
    r = await call(bridge, 'GET', '/status', token);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.state, 'idle');
    assert.strictEqual(r.body.transport, undefined);
    r = await call(bridge, 'POST', '/session/open', token, { nodeId: 'dev-1' });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.body.error, 'bad-nodeId');
});
