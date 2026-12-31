'use strict';
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Bridge } = require('../src/bridge');
const { TokenStore } = require('../src/tokens');
const { InputChannel, KvmSession } = require('../src/kvm');

const NODE = 'node//LATENCY1234567890';
const accepted = () => ({ status: 'SENT_ACCEPTED' });

// Structural JPEG header and opaque bytes. No remote host or decoder is used.
function tile(height = 100) {
    const b = Buffer.alloc(5100);
    b.writeUInt16BE(3);
    b.writeUInt16BE(b.length, 2);
    b.set([0xff,0xd8,0xff,0xc0,0,17,8,0,height,0,100,3], 8);
    b.set([0xff,0xd9], b.length - 2);
    return b;
}
function socket() {
    return { closed: false, socket: { writable: true }, getStats: () => ({ readyState: 1, closed: false }) };
}

// Real grant, open, KVM framing and input queue, with only the network
// transport replaced. An older bridge requesting cmd 6 gets a reply too.
async function fixture(t,{nodeId=NODE,open=true}={}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-control-'));
    const file = name => path.join(root, name);
    fs.writeFileSync(file('credentials'), JSON.stringify({ user: 'test', pass: 'fixture' }));
    const b = new Bridge({
        tokensPath: file('tokens'), auditDir: file('audit'), replayDir: file('replay'),
        outboxPath: file('outbox'), acksPath: file('acks'), secretStorePath: file('credentials'),
        sockPath: file('sock'), disabledPath: file('disabled'), coolingPath: file('cooling'),
        configPath: file('config'), tcpPort: 0, closeTimeoutMs: 10, controlEnabled: true,
    });
    const token = TokenStore.generate('assistant', { boundNodeId: nodeId, expiresAt: Date.now() + 3600000 });
    b.tokens.add(token.record);
    const writes = [];
    b.kvmFactory = opts => {
        const k = new KvmSession(opts);
        k.connect = async () => {
            k.paired = true;
            let clipboard = '';
            k.ctrl = { ...socket(), sendText(raw) {
                let msg; try { msg = JSON.parse(raw); } catch { return accepted(); }
                if (msg.action === 'msg' && (msg.type === 'setclip' || msg.type === 'getclip')) {
                    if (msg.type === 'setclip') clipboard = String(msg.data || '');
                    const reply = msg.type === 'setclip'
                        ? { action: 'msg', type: 'setclip', success: true, nodeid: k.nodeid }
                        : { action: 'msg', type: 'getclip', data: clipboard, nodeid: k.nodeid };
                    setImmediate(() => {
                        for (const w of [...k.ctrlWaiters]) if (w.pred(reply)) w.res(reply);
                    });
                }
                return accepted();
            } };
            k.relay = { ...socket(), sendBinary(buf) {
                writes.push(buf);
                if (buf.readUInt16BE(0) === 6) setImmediate(() => k._feedBinary(tile()));
                return accepted();
            } };
            k.screenW = k.screenH = 100;
            k.inputLocked = false;
            k.input = new InputChannel(buf => k.relay.sendBinary(buf), { epochProvider: opts.getInputEpoch });
            k._feedBinary(tile());
        };
        k.close = async () => { k.closed = true; };
        k.isTransportDestroyed = () => k.closed;
        return k;
    };
    t.after(async () => {
        await (b._closeInFlight || b._closeSession('test-teardown'));
        fs.rmSync(root, { recursive: true, force: true });
    });
    const request = async (route, body, headers={}) => {
        const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
        req.method = body ? 'POST' : 'GET';
        req.url = '/session/' + (route === 'open' ? '' : b.session.id + '/') + route;
        req.headers = { authorization: 'Bearer ' + token.plaintext, ...headers };
        const res = {
            writeHead(code) { this.code = code; },
            end(raw) { this.body = typeof raw === 'string' ? JSON.parse(raw) : raw; },
        };
        await b._handle(req, res);
        return res;
    };
    if (!open) return {b,writes,file,token};
    const opened = await request('open', {nodeId});
    assert.equal(opened.code, 200, JSON.stringify(opened.body));
    const s = b.session;
    return { b, s, k: s.kvm, writes, request, opened: opened.body };
}

module.exports = {fixture,NODE,tile,accepted};
