'use strict';
// Gate-8 HTTP witness driver: real HTTP requests against bridge.js
// (transport=qfcore) on loopback isolation. Token is read from a 0600
// state file and never printed; account/device/session appear as labels.
// Mock disclosure: qfcore-agent runs --mock; this proves the
// bridge.js HTTP -> QfcoreChannel -> qfcore chain, not a real desktop.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

const RUN = __dirname;
const PORT = Number(process.env.BRIDGE_TCP || 18101);
const DEVICE = 'dev-1';
const token = fs.readFileSync(path.join(RUN, 'state', 'http-token.txt'), 'utf8').trim();
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function req(method, p, body, useToken = true) {
    return new Promise((resolve, reject) => {
        const raw = body === undefined ? null : JSON.stringify(body);
        const r = http.request({
            host: '127.0.0.1', port: PORT, path: p, method, timeout: 60000,
            headers: {
                ...(useToken ? { authorization: 'Bearer ' + token } : {}),
                ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}),
            },
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch (e) { /* keep null */ }
                resolve({ status: res.statusCode, json, bytes: Buffer.byteLength(text) });
            });
        });
        r.on('timeout', () => r.destroy(new Error('http timeout ' + method + ' ' + p)));
        r.on('error', reject);
        if (raw) r.write(raw);
        r.end();
    });
}
function record(step, method, p, r, ok, fields) {
    results.push({ step, method, path: p, httpStatus: r ? r.status : null, result: ok ? 'PASS' : 'FAIL', fields });
    console.log(JSON.stringify(results[results.length - 1]));
}
async function step(name, method, p, body, check, opts = {}) {
    await sleep(300);
    try {
        // Sporadic QUIC CONNECTION_REFUSED from qfcore server under rapid
        // controller sessions (probe: single refusal, next try succeeds).
        // Retry the SAME HTTP request with backoff; attempts recorded.
        let r = await req(method, p, body, opts.token !== false);
        let attempts = 1;
        while (r.status === 502 && r.json && String(r.json.detail || '').includes('CONNECTION_REFUSED') && attempts < 10) {
            await sleep(3000);
            r = await req(method, p, body, opts.token !== false);
            attempts++;
        }
        const { ok, fields } = check(r);
        record(name, method, opts.labelPath || p, r, ok, { ...fields, attempts });
        return r;
    } catch (e) {
        record(name, method, opts.labelPath || p, null, false, { error: String(e.message || e) });
        return null;
    }
}
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));

async function main() {
    await step('status-no-token', 'GET', '/status', undefined,
        (r) => ({ ok: r.status === 401 && r.json && r.json.error === 'missing-token', fields: pick(r.json, ['error']) }),
        { token: false });
    await step('status', 'GET', '/status', undefined, (r) => ({
        ok: r.status === 200 && r.json.transport === 'qfcore' && r.json.state === 'idle'
            && r.json.qfcore && r.json.qfcore.configured === true && r.json.controlEnabled === true,
        fields: { ...pick(r.json, ['ok', 'version', 'transport', 'state', 'controlEnabled']), qfcore: r.json && r.json.qfcore },
    }));
    // devices with retry until mock agent registration is visible online
    let devicesOk = false, attempts = 0, lastDevices = null;
    for (attempts = 1; attempts <= 15; attempts++) {
        try {
            const r = await req('GET', '/devices');
            lastDevices = r;
            if (r.status === 200 && (r.json.devices || []).some((d) => d.id === DEVICE && d.online)) { devicesOk = true; break; }
        } catch (e) { lastDevices = null; }
        await sleep(2000);
    }
    record('devices', 'GET', '/devices', lastDevices, devicesOk,
        { attempts: Math.min(attempts, 15), transport: lastDevices && lastDevices.json && lastDevices.json.transport,
          devices: lastDevices && lastDevices.json ? lastDevices.json.devices : null });

    const open = await step('session-open', 'POST', '/session/open', { deviceId: DEVICE, frames: 10 }, (r) => ({
        ok: r.status === 200 && r.json.transport === 'qfcore' && r.json.state === 'live' && !!r.json.sessionId,
        fields: { ...pick(r.json, ['ok', 'transport', 'deviceId', 'state', 'generation']), session: 'sess-1', frames: r.json && r.json.frames },
    }));
    const sid = open && open.json && open.json.sessionId;
    if (!sid) throw new Error('session open failed, cannot continue');
    const S = '/session/' + sid, L = '/session/sess-1';

    await step('session-status', 'GET', S + '/status', undefined, (r) => ({
        ok: r.status === 200 && r.json.state === 'live' && r.json.deviceId === DEVICE,
        fields: pick(r.json, ['ok', 'transport', 'state', 'deviceId', 'generation', 'controlEnabled', 'counters']),
    }), { labelPath: L + '/status' });
    await step('snapshot', 'GET', S + '/snapshot?frames=10', undefined, (r) => ({
        ok: r.status === 200 && r.json.frames === 10 && r.json.framesDecoded === 10 && r.json.gaps === 0 && r.json.image === null,
        fields: pick(r.json, ['ok', 'transport', 'deviceId', 'generation', 'frames', 'framesDecoded', 'keyframes', 'gaps', 'image', 'note']),
    }), { labelPath: L + '/snapshot?frames=10' });
    const inputCheck = (wantEvents) => (r) => ({
        ok: r.status === 200 && r.json.transport === 'qfcore' && r.json.events === wantEvents && r.json.acked >= wantEvents,
        fields: pick(r.json, ['ok', 'transport', 'events', 'acked', 'line', 'error', 'code', 'detail']),
    });
    await step('mouse-move', 'POST', S + '/mouse', { action: 'move', x: 100, y: 100 }, inputCheck(1), { labelPath: L + '/mouse' });
    await step('mouse-click', 'POST', S + '/mouse', { action: 'click', x: 120, y: 90, button: 'left' }, inputCheck(1), { labelPath: L + '/mouse' });
    await step('mouse-wheel', 'POST', S + '/mouse', { action: 'wheel', deltaY: -3 }, inputCheck(1), { labelPath: L + '/mouse' });
    await step('key', 'POST', S + '/key', { key: 'Enter' }, inputCheck(1), { labelPath: L + '/key' });
    await step('key-char', 'POST', S + '/key', { char: 'a' }, inputCheck(1), { labelPath: L + '/key' });
    await step('text', 'POST', S + '/text', { text: 'gate8-http' }, inputCheck(1), { labelPath: L + '/text' });
    await step('batch', 'POST', S + '/batch',
        { events: [{ type: 'move', x: 1, y: 2 }, { type: 'wheel', dx: 0, dy: -1 }, { type: 'key', key: 'b' }] },
        inputCheck(3), { labelPath: L + '/batch' });

    const marker = 'gate8-http-clip-' + Date.now();
    await step('clipboard-set', 'POST', S + '/clipboard', { text: marker }, (r) => ({
        ok: r.status === 200 && r.json.transport === 'qfcore',
        fields: { ...pick(r.json, ['ok', 'transport', 'bytes', 'error', 'code', 'detail']), marker, mockClipboard: true },
    }), { labelPath: L + '/clipboard' });
    await step('clipboard-get', 'GET', S + '/clipboard', undefined, (r) => ({
        ok: r.status === 200 && typeof (r.json && r.json.text) === 'string' && r.json.text.includes(marker),
        fields: { ok: r.json && r.json.ok, transport: r.json && r.json.transport, bytes: r.json && r.json.bytes, error: r.json && r.json.error, code: r.json && r.json.code, detail: r.json && r.json.detail,
                  containsMarker: !!(r.json && typeof r.json.text === 'string' && r.json.text.includes(marker)), mockClipboard: true },
    }), { labelPath: L + '/clipboard' });

    const putLocal = path.join(RUN, 'gate8-http-put.bin');
    const getLocal = path.join(RUN, 'gate8-http-get.bin');
    fs.writeFileSync(putLocal, crypto.randomBytes(1048576));
    const putSha = sha256File(putLocal);
    await step('file-put', 'POST', S + '/file', { op: 'put', local: putLocal, remote: 'inbox' }, (r) => ({
        ok: r.status === 200 && r.json.op === 'put',
        fields: { ...pick(r.json, ['ok', 'transport', 'op', 'line', 'error', 'code', 'detail']), bytes: 1048576, putSha256: putSha },
    }), { labelPath: L + '/file' });
    await step('file-get', 'POST', S + '/file', { op: 'get', local: getLocal, remote: 'inbox/gate8-http-put.bin' }, (r) => {
        const getSha = fs.existsSync(getLocal) ? sha256File(getLocal) : null;
        return {
            ok: r.status === 200 && r.json.op === 'get' && r.json.bytes === 1048576 && getSha === putSha,
            fields: { ...pick(r.json, ['ok', 'transport', 'op', 'bytes', 'line', 'error', 'code', 'detail']), putSha256: putSha, getSha256: getSha },
        };
    }, { labelPath: L + '/file' });

    await step('unsupported-drag-honest-501', 'POST', S + '/drag', {}, (r) => ({
        ok: r.status === 501 && r.json.error === 'qfcore-route-unsupported' && r.json.transport === 'qfcore',
        fields: pick(r.json, ['error', 'transport']),
    }), { labelPath: L + '/drag' });

    await step('session-close', 'POST', S + '/close', {}, (r) => ({
        ok: r.status === 200 && r.json.closed === true && r.json.transport === 'qfcore',
        fields: pick(r.json, ['ok', 'transport', 'closed']),
    }), { labelPath: L + '/close' });
    await step('status-after-close', 'GET', '/status', undefined, (r) => ({
        ok: r.status === 200 && r.json.state === 'idle' && r.json.sessionId === null,
        fields: { ...pick(r.json, ['ok', 'transport', 'state']), lastClosedTransport: r.json && r.json.lastClosed && r.json.lastClosed.transport },
    }));
    await step('snapshot-after-close-404', 'GET', S + '/snapshot?frames=1', undefined, (r) => ({
        ok: r.status === 404 && r.json.error === 'session-not-found',
        fields: pick(r.json, ['error']),
    }), { labelPath: L + '/snapshot?frames=1' });

    const pass = results.filter((r) => r.result === 'PASS').length;
    const summary = { total: results.length, pass, fail: results.length - pass,
        entry: 'bridge.js HTTP 127.0.0.1:' + PORT + ' transport=qfcore', mockAgent: true, pacingMsBetweenSteps: 300, refusedRetry: '502 CONNECTION_REFUSED -> same request, 3s backoff, max 10 attempts', results };
    fs.writeFileSync(path.join(RUN, 'results.json'), JSON.stringify(summary, null, 2) + '\n');
    console.log('HTTP_DRIVER_SUMMARY pass=' + pass + '/' + results.length);
    process.exit(summary.fail === 0 ? 0 : 1);
}
main().catch((e) => { console.error('http-driver fatal', e.message); process.exit(2); });
