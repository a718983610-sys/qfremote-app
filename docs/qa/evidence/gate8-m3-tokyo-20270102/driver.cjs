'use strict';
// Gate-8 M3 evidence driver: assistbridge BODY business chain over
// transport=qfcore, loopback isolation only.
// Path under test (all assistbridge's own code, no direct controller CLI):
//   src/config.js loadConfig()  (BRIDGE_CONFIG -> isolated bridge-config.json)
//   src/qfcore-channel.js resolveTransport() + QfcoreChannel.fromConfig()
//   channel.listDevices/connectFrames/input/filePut/fileGet/
//           clipboardSet/clipboardGet
//   src/mc-session.js legacy entries must refuse under
//   QFR_BRIDGE_TRANSPORT=qfcore (assertLegacyAllowed guard).
// Mock disclosure: qfcore-agent runs --mock (capture/input/clipboard mock,
// file native). This proves the assistbridge->qfcore business chain, not a
// real desktop.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RUN = __dirname;
const APP = process.env.ASSISTBRIDGE_SRC; // .../server/assistbridge/src
if (!APP) { console.error('ASSISTBRIDGE_SRC unset'); process.exit(2); }
const { loadConfig } = require(path.join(APP, 'config.js'));
const { QfcoreChannel, resolveTransport, assertLegacyAllowed } =
    require(path.join(APP, 'qfcore-channel.js'));
const mcSession = require(path.join(APP, 'mc-session.js'));

const DEVICE = 'dev-1';
const results = [];
function record(step, ok, detail) {
    results.push({ step, result: ok ? 'PASS' : 'FAIL', detail });
    console.log(JSON.stringify(results[results.length - 1]));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

async function main() {
    // --- config + transport resolution through assistbridge code ---
    const cfg = loadConfig();
    const transport = resolveTransport(cfg, process.env);
    record('config-transport', transport === 'qfcore' && cfg.transport === 'qfcore',
        { configPath: cfg.configPath, cfgTransport: cfg.transport,
          envTransport: process.env.QFR_BRIDGE_TRANSPORT || null,
          resolved: transport, qfcoreServer: cfg.qfcoreServer,
          qfcoreAllowTestKeys: cfg.qfcoreAllowTestKeys,
          qfcoreAccount: cfg.qfcoreAccount });
    const channel = QfcoreChannel.fromConfig(cfg, process.env);
    record('channel-from-config', !!channel,
        { server: channel.server, controllerBin: channel.controllerBin,
          allowTestKeys: channel.allowTestKeys,
          provisionFile: channel.provisionFile,
          serverCertDer: channel.serverCertDer, account: channel.account });

    // --- legacy guard: env=qfcore refuses all three legacy entries ---
    let refused = 0; const guardDetail = {};
    for (const [name, fn] of [
        ['login', () => mcSession.login('probe', 'probe')],
        ['connectControl', () => mcSession.connectControl('probe')],
        ['connectRelay', () => mcSession.connectRelay('probe', 'node//probe', 1, null)],
    ]) {
        try { await fn(); guardDetail[name] = 'NOT-REFUSED'; }
        catch (e) {
            guardDetail[name] = e.code || e.message;
            if (e.code === 'LEGACY_TRANSPORT_DISABLED') refused++;
        }
    }
    record('legacy-guard-env-qfcore', refused === 3,
        { refused: refused + '/3', ...guardDetail });
    // Gap probe (no dial): guard reads env only, not config.transport.
    const saved = process.env.QFR_BRIDGE_TRANSPORT;
    delete process.env.QFR_BRIDGE_TRANSPORT;
    let configOnlyGuard = 'throws';
    try { assertLegacyAllowed(); configOnlyGuard = 'does-not-throw'; } catch (_) {}
    process.env.QFR_BRIDGE_TRANSPORT = saved;
    record('legacy-guard-config-only-probe', true,
        { note: 'informational: config.transport=qfcore without env',
          assertLegacyAllowed: configOnlyGuard });

    // --- business chain ---
    let devices = null, attempts = 0;
    for (attempts = 1; attempts <= 3; attempts++) {
        try {
            devices = await channel.listDevices({ timeoutMs: 12000 });
            if (devices.some((d) => d.id === DEVICE && d.online)) break;
        } catch (e) { devices = [{ error: e.code + ': ' + e.message }]; }
        await sleep(2000);
    }
    record('listDevices',
        !!(devices && devices.some((d) => d.id === DEVICE && d.online)),
        { attempts: Math.min(attempts, 3), devices });

    try {
        const r = await channel.connectFrames(DEVICE, 30, { timeoutMs: 12000 });
        record('connectFrames', r.frames === 30 && r.framesDecoded === 30 && r.gaps === 0, r);
    } catch (e) { record('connectFrames', false, { error: e.code + ': ' + e.message }); }

    try {
        const events = [
            { type: 'move', x: 100, y: 100 },
            { type: 'click', button: 'left', x: 100, y: 100 },
            { type: 'wheel', dx: 0, dy: -3 },
            { type: 'key', key: 'a' },
            { type: 'text', text: 'gate8' },
        ];
        const r = await channel.input(DEVICE, events, { timeoutMs: 12000 });
        record('input', r.events === 5 && r.acked === 7, { ...r, mockInput: true });
    } catch (e) { record('input', false, { error: e.code + ': ' + e.message }); }

    const putLocal = path.join(RUN, 'gate8-put.bin');
    const getLocal = path.join(RUN, 'gate8-get.bin');
    fs.writeFileSync(putLocal, crypto.randomBytes(1048576));
    const putSha = sha256File(putLocal);
    try {
        const put = await channel.filePut(DEVICE, putLocal, 'inbox', { timeoutMs: 12000 });
        const get = await channel.fileGet(DEVICE, 'inbox/gate8-put.bin', getLocal, { timeoutMs: 12000 });
        const getSha = fs.existsSync(getLocal) ? sha256File(getLocal) : null;
        record('filePut-fileGet', putSha === getSha && get.bytes === 1048576,
            { bytes: 1048576, putSha256: putSha, getSha256: getSha,
              putLine: put.line, getLine: get.line, getBytes: get.bytes });
    } catch (e) { record('filePut-fileGet', false, { error: e.code + ': ' + e.message, putSha256: putSha }); }

    const marker = 'gate8-clip-assistbridge-' + Date.now();
    try {
        const setLine = await channel.clipboardSet(DEVICE, marker, { timeoutMs: 12000 });
        const got = await channel.clipboardGet(DEVICE, { timeoutMs: 12000 });
        record('clipboardSet-clipboardGet', got.includes(marker),
            { marker, setLine, getReturned: got, mockClipboard: true,
              note: 'adapter returns controller stdout incl. session-open line' });
    } catch (e) { record('clipboardSet-clipboardGet', false, { error: e.code + ': ' + e.message, marker }); }

    // --- reconnect: fresh controller session after full chain ---
    try {
        const devs2 = await channel.listDevices({ timeoutMs: 12000 });
        const r2 = await channel.connectFrames(DEVICE, 30, { timeoutMs: 12000 });
        record('reconnect-session',
            devs2.some((d) => d.id === DEVICE && d.online) &&
            r2.frames === 30 && r2.framesDecoded === 30 && r2.gaps === 0,
            { devices: devs2, frames: r2 });
    } catch (e) { record('reconnect-session', false, { error: e.code + ': ' + e.message }); }

    const pass = results.filter((r) => r.result === 'PASS').length;
    const summary = { total: results.length, pass, fail: results.length - pass, results };
    fs.writeFileSync(path.join(RUN, process.env.RESULTS_FILE || 'results.json'),
        JSON.stringify(summary, null, 2) + '\n');
    console.log('DRIVER_SUMMARY pass=' + pass + '/' + results.length);
    process.exit(summary.fail === 0 ? 0 : 1);
}
main().catch((e) => { console.error('driver fatal', e); process.exit(2); });
