'use strict';
// Gate-8: QFCore transport adapter + legacy-dial guard.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { QfcoreChannel, resolveTransport, assertLegacyAllowed } = require('../src/qfcore-channel');
const mc = require('../src/mc-session');

function fakeSpawn(stdout, code = 0, capture = {}) {
    return (bin, args) => {
        capture.bin = bin; capture.args = args;
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => {};
        process.nextTick(() => {
            if (stdout) child.stdout.emit('data', stdout);
            child.emit('close', code);
        });
        return child;
    };
}

test('transport defaults to legacy, qfcore only when explicit', () => {
    assert.strictEqual(resolveTransport({}, {}), 'legacy');
    assert.strictEqual(resolveTransport({ transport: 'qfcore' }, {}), 'qfcore');
    assert.strictEqual(resolveTransport({}, { QFR_BRIDGE_TRANSPORT: 'qfcore' }), 'qfcore');
    assert.throws(() => resolveTransport({ transport: 'bogus' }, {}), /QFCORE_TRANSPORT_INVALID/);
});

test('legacy dial guard refuses in qfcore mode only', async () => {
    assert.doesNotThrow(() => assertLegacyAllowed({}));
    assert.throws(() => assertLegacyAllowed({ QFR_BRIDGE_TRANSPORT: 'qfcore' }),
        /LEGACY_TRANSPORT_DISABLED/);
    process.env.QFR_BRIDGE_TRANSPORT = 'qfcore';
    try {
        await assert.rejects(() => mc.login('u', 'p'), /LEGACY_TRANSPORT_DISABLED/);
        await assert.rejects(() => mc.connectControl('c'), /LEGACY_TRANSPORT_DISABLED/);
        await assert.rejects(() => mc.connectRelay('c', 'n', 't', 'a'), /LEGACY_TRANSPORT_DISABLED/);
    } finally { delete process.env.QFR_BRIDGE_TRANSPORT; }
});

test('config validation fail-closed', () => {
    assert.throws(() => new QfcoreChannel({}), /controllerBin/);
    assert.throws(() => new QfcoreChannel({ controllerBin: '/bin/x', server: 'bad' }),
        /bad server/);
    assert.throws(() => new QfcoreChannel({ controllerBin: '/bin/x' }),
        /provisionFile and serverCertDer/);
    assert.doesNotThrow(() => new QfcoreChannel(
        { controllerBin: '/bin/x', allowTestKeys: true }));
});

test('listDevices parses controller output, no shell, auth args present', async () => {
    const cap = {};
    const ch = new QfcoreChannel({
        controllerBin: '/opt/qfcore-controller', allowTestKeys: true,
        server: '127.0.0.1:19443', spawnImpl: fakeSpawn('dev-1\tbox\tlinux\tonline\ndev-2\tpc\twindows\toffline\n', 0, cap),
    });
    const devs = await ch.listDevices();
    assert.deepStrictEqual(devs, [
        { id: 'dev-1', name: 'box', platform: 'linux', online: true },
        { id: 'dev-2', name: 'pc', platform: 'windows', online: false },
    ]);
    assert.ok(cap.args.includes('--test-keys'));
    assert.ok(cap.args.includes('127.0.0.1:19443'));
    assert.ok(!cap.args.some((a) => /8443|control\.ashx|meshrelay/.test(a)));
});

test('connectFrames parses session and frame summary', async () => {
    const out = 'session open: device=dev-1 generation=3 granted=[ViewDesktop]\n' +
        'frame seq=0 1280x800 keyframe=true bgra=4096000B\n' +
        'frame seq=1 1280x800 keyframe=false bgra=4096000B\n' +
        'frames=2 keyframes=1 gaps=0\n';
    const ch = new QfcoreChannel({
        controllerBin: '/bin/x', allowTestKeys: true, spawnImpl: fakeSpawn(out),
    });
    const r = await ch.connectFrames('dev-1', 2);
    assert.deepStrictEqual(r, {
        device: 'dev-1', generation: '3', frames: 2,
        framesDecoded: 2, keyframes: 1, gaps: 0,
    });
});

test('controller failure surfaces, never falls back', async () => {
    const ch = new QfcoreChannel({
        controllerBin: '/bin/x', allowTestKeys: true, spawnImpl: fakeSpawn('', 1),
    });
    await assert.rejects(() => ch.listDevices(), /QFCORE_CONTROLLER_FAILED/);
});

test('input sends --events JSON contract, no legacy endpoint tokens', async () => {
    const cap = {};
    const ch = new QfcoreChannel({
        controllerBin: '/opt/qfcore-controller', allowTestKeys: true,
        server: '127.0.0.1:19443', spawnImpl: fakeSpawn('input acked=5\n', 0, cap),
    });
    const r = await ch.input('dev-1', [
        { type: 'move', x: 10, y: 20 },
        { type: 'click', button: 'right', x: 10, y: 20 },
        { type: 'wheel', dy: -3 },
        { type: 'key', key: 'Enter' },
        { type: 'text', text: 'hi' },
    ]);
    assert.deepStrictEqual(r, { events: 5, acked: 5, line: 'input acked=5' });
    assert.strictEqual(cap.args[0], 'input');
    const evIdx = cap.args.indexOf('--events');
    assert.ok(evIdx > 0);
    assert.deepStrictEqual(JSON.parse(cap.args[evIdx + 1]), [
        { type: 'move', x: 10, y: 20 },
        { type: 'click', button: 'right', x: 10, y: 20 },
        { type: 'wheel', dx: 0, dy: -3 },
        { type: 'key', key: 'Enter' },
        { type: 'text', text: 'hi' },
    ]);
    assert.ok(!cap.args.some((a) => /8443|control\.ashx|meshrelay/.test(a)));
});

test('input validation fails closed before spawn', async () => {
    let spawned = 0;
    const ch = new QfcoreChannel({
        controllerBin: '/bin/x', allowTestKeys: true,
        spawnImpl: () => { spawned++; throw new Error('must not spawn'); },
    });
    await assert.rejects(() => ch.input('d', []), /QFCORE_INPUT_INVALID/);
    await assert.rejects(() => ch.input('d', [{ type: 'bogus' }]), /QFCORE_INPUT_INVALID/);
    await assert.rejects(() => ch.input('d', [{ type: 'move', x: 'a', y: 1 }]), /QFCORE_INPUT_INVALID/);
    await assert.rejects(() => ch.input('d', [{ type: 'click', button: 'side' }]), /QFCORE_INPUT_INVALID/);
    await assert.rejects(() => ch.input('d', [{ type: 'key', key: '' }]), /QFCORE_INPUT_INVALID/);
    assert.strictEqual(spawned, 0);
});

test('input controller failure surfaces once, never falls back', async () => {
    let spawns = 0;
    const base = fakeSpawn('', 1);
    const ch = new QfcoreChannel({
        controllerBin: '/bin/x', allowTestKeys: true,
        spawnImpl: (bin, args) => { spawns++; return base(bin, args); },
    });
    await assert.rejects(() => ch.input('dev-1', [{ type: 'key', key: 'a' }]),
        /QFCORE_CONTROLLER_FAILED/);
    assert.strictEqual(spawns, 1);
});

test('input honours AbortSignal and timeout', async () => {
    const hanging = () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
        child.kill = () => {};
        return child;
    };
    const ch = new QfcoreChannel({
        controllerBin: '/bin/x', allowTestKeys: true, spawnImpl: hanging,
    });
    const ac = new AbortController();
    const p = ch.input('dev-1', [{ type: 'key', key: 'a' }], { signal: ac.signal });
    ac.abort();
    await assert.rejects(p, /QFCORE_ABORTED/);
    await assert.rejects(
        () => ch.input('dev-1', [{ type: 'key', key: 'a' }], { timeoutMs: 20 }),
        /QFCORE_TIMEOUT/);
});

test('qfcore mode: input path clean, legacy entries still refused', async () => {
    process.env.QFR_BRIDGE_TRANSPORT = 'qfcore';
    try {
        await assert.rejects(() => mc.login('u', 'p'), /LEGACY_TRANSPORT_DISABLED/);
        await assert.rejects(() => mc.connectControl('c'), /LEGACY_TRANSPORT_DISABLED/);
        await assert.rejects(() => mc.connectRelay('c', 'n', 't', 'a'), /LEGACY_TRANSPORT_DISABLED/);
    } finally { delete process.env.QFR_BRIDGE_TRANSPORT; }
});
