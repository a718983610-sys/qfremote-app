'use strict';
// Gate-3 non-simulated host witness: real XTest injection into a real Xvfb
// desktop, host-sender signs receipt with read-back from the actual X server
// (pointer query + xev event capture), receipt channel verifies.
// No simulated encoder: encoded params come from xdotool/xev observations.
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { createReceiptChannel } = require('../src/host-receipt');
const { createHostSender } = require('../src/host-sender');

const DISPLAY = ':98';
const env = { ...process.env, DISPLAY };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function xdotool(...args) { return execFileSync('xdotool', args, { env, encoding: 'utf8' }).trim(); }

async function main() {
    const xvfb = spawn('Xvfb', [DISPLAY, '-screen', '0', '1280x800x24'], { stdio: 'ignore' });
    const results = [];
    let xev;
    try {
        await sleep(800);
        const xevLog = '/tmp/gate3-xev.log';
        fs.writeFileSync(xevLog, '');
        const fd = fs.openSync(xevLog, 'a');
        xev = spawn('xev', ['-geometry', '800x600+100+100'], { env, stdio: ['ignore', fd, fd] });
        await sleep(800);
        const win = xdotool('search', '--name', 'Event Tester').split('\n')[0];
        xdotool('windowfocus', '--sync', win);
        xdotool('mousemove', '10', '10');
        const before = xdotool('getmouselocation');

        const key = crypto.randomBytes(32);
        const sent = [];
        const handlers = new Map();
        const transport = {
            on: (t, fn) => { handlers.set(t, fn); return () => handlers.delete(t); },
            onClose: () => {},
            send: async (type, payload) => { sent.push({ type, payload }); },
        };
        const channel = createReceiptChannel({ key, sessionId: 'sess-witness', generation: 1, deviceId: 'device-witness', requireEncodedParams: true, ttlMs: 10000 });
        const sender = createHostSender({
            transport, sharedSecret: key, sessionId: 'sess-witness', generation: 1, deviceId: 'device-witness',
            injectInput: async (op) => {
                const p = op.payload;
                if (op.kind === 'mouse') {
                    xdotool('mousemove', String(p.x), String(p.y), 'click', '1');
                    await sleep(300);
                    const loc = xdotool('getmouselocation'); // x:320 y:200 screen:0 window:...
                    const m = loc.match(/x:(\d+) y:(\d+)/);
                    return { executed: true, resultCode: 'OK', encoded: { kind: 'mouse', action: 'click', x: Number(m[1]), y: Number(m[2]), button: 1 } };
                }
                if (op.kind === 'key') {
                    xdotool('key', p.keysym);
                    await sleep(400);
                    const log = fs.readFileSync(xevLog, 'utf8');
                    const km = [...log.matchAll(/KeyPress event[\s\S]*?keycode (\d+) \(keysym 0x[0-9a-f]+, (\w+)\)/g)].pop();
                    if (!km) return { executed: false, resultCode: 'NO_XEV_KEY' };
                    return { executed: true, resultCode: 'OK', encoded: { kind: 'key', keycode: Number(km[1]), keysym: km[2] } };
                }
                if (op.kind === 'wheel') {
                    xdotool('mousemove', '320', '200', 'click', '4');
                    await sleep(400);
                    const log = fs.readFileSync(xevLog, 'utf8');
                    const bm = [...log.matchAll(/ButtonPress event[\s\S]*?button (\d+)/g)].pop();
                    if (!bm) return { executed: false, resultCode: 'NO_XEV_BUTTON' };
                    return { executed: true, resultCode: 'OK', encoded: { kind: 'wheel', button: Number(bm[1]) } };
                }
                return { executed: false, resultCode: 'UNKNOWN_KIND' };
            },
        });
        sender.install();

        const ops = [
            { opId: 'w-mouse', kind: 'mouse', payload: { x: 320, y: 200 }, expectedEncoded: { kind: 'mouse', action: 'click', x: 320, y: 200, button: 1 } },
            { opId: 'w-key', kind: 'key', payload: { keysym: 'a' }, expectedEncoded: { kind: 'key', keycode: 38, keysym: 'a' } },
            { opId: 'w-wheel', kind: 'wheel', payload: {}, expectedEncoded: { kind: 'wheel', button: 4 } },
        ];
        for (const op of ops) {
            const issued = channel.issue(op);
            if (!issued.ok) throw new Error('issue failed ' + JSON.stringify(issued));
            await handlers.get('qfHostOp')(issued.request);
            for (const m of sent.splice(0)) {
                const r = m.type === 'qfHostAck' ? await channel.handleAck(m.payload) : await channel.handleReceipt(m.payload);
                results.push({ opId: op.opId, type: m.type, result: r, encoded: m.payload.encoded || null });
            }
            const st = channel.get(op.opId);
            results.push({ opId: op.opId, state: st && st.status, ackState: st && st.ackState });
        }
        const after = xdotool('getmouselocation');
        const xevTail = fs.readFileSync(xevLog, 'utf8').split('\n').filter((l) => /KeyPress|ButtonPress|keycode|button/.test(l)).slice(-12);
        console.log(JSON.stringify({ before, after, results, xevTail }, null, 2));
        const ok = ops.every((op) => { const s = channel.get(op.opId); return s && s.status === 'EXECUTED' && s.ackState === 'acked'; });
        console.log(ok ? 'WITNESS PASS' : 'WITNESS FAIL');
        process.exitCode = ok ? 0 : 1;
    } finally {
        if (xev) xev.kill();
        xvfb.kill();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
