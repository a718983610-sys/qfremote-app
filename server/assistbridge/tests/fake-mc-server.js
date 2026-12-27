'use strict';
// 隔离测试专用假 MeshCentral 服务器（不连接任何真实服务）。
// 实现 connect-session 子集与真实 KvmSession.connect() 所需的协议面：
//   POST /login（Set-Cookie xid）、WS /control.ashx（authcookie／nodes／tunnel）、
//   WS /meshrelay.ashx（配对信号 'c'＋cmd 7 屏幕尺寸＋cmd 3 首帧 tile；
//   cmd 6 刷新请求回一帧新 tile）。各阶段延迟可由 cfg 控制，用于制造
//   「连接中取消」的时间窗；stats 提供服务端视角的连接计数与在途 socket 数，
//   用于断言取消后底层连接被真正终止、重试不重复占用资源。
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function acceptKey(key) {
    return crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
}

function encodeFrame(opcode, payload) {
    const len = payload.length;
    let head;
    if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
    else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
    head[0] = 0x80 | opcode;
    return Buffer.concat([head, payload]);
}

// 最小 WS 连接封装：解析客户端掩码帧（text/binary/close/ping），发送无掩码帧。
function wrapSocket(socket, onText, onClose, onBinary) {
    let buf = Buffer.alloc(0);
    let closed = false;
    const conn = {
        socket,
        sendText(str) { if (!closed && !socket.destroyed) { try { socket.write(encodeFrame(1, Buffer.from(str, 'utf8'))); } catch (e) {} } },
        sendBinary(b) { if (!closed && !socket.destroyed) { try { socket.write(encodeFrame(2, Buffer.isBuffer(b) ? b : Buffer.from(b))); } catch (e) {} } },
        close() { if (!closed) { closed = true; try { socket.end(); } catch (e) {} } },
    };
    socket.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
            if (buf.length < 2) return;
            const b0 = buf[0], b1 = buf[1];
            const opcode = b0 & 0x0f;
            const masked = (b1 & 0x80) !== 0;
            let len = b1 & 0x7f, off = 2;
            if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
            else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
            let maskKey = null;
            if (masked) { if (buf.length < off + 4) return; maskKey = buf.slice(off, off + 4); off += 4; }
            if (buf.length < off + len) return;
            let payload = buf.slice(off, off + len);
            buf = buf.slice(off + len);
            if (maskKey) { const p = Buffer.alloc(len); for (let i = 0; i < len; i++) p[i] = payload[i] ^ maskKey[i & 3]; payload = p; }
            if (opcode === 9) { try { socket.write(encodeFrame(10, payload)); } catch (e) {} continue; }
            if (opcode === 8) { try { socket.write(encodeFrame(8, Buffer.alloc(0))); } catch (e) {} socket.end(); continue; }
            if (opcode === 1) onText(payload.toString('utf8'));
            else if (opcode === 2 && typeof onBinary === 'function') onBinary(payload);
        }
    });
    socket.on('close', () => { if (!closed) { closed = true; } onClose(); });
    socket.on('error', () => {});
    return conn;
}

function startFakeMc({ nodeid } = {}) {
    const cert = fs.readFileSync(path.join(__dirname, 'fixtures', 'cert.pem'));
    const key = fs.readFileSync(path.join(__dirname, 'fixtures', 'key.pem'));
    const cfg = {
        nodeid: nodeid || 'node//faketarget',
        loginDelayMs: 0, controlDelayMs: 0, relayDelayMs: 0,
        authcookieDelayMs: 0, nodesDelayMs: 0, pairDelayMs: 30,
        // Optional real-SOF full frame, e.g. 1088 to model MeshCentral's
        // MCU-padded 1920x1080 desktop. 0 keeps the historical SOF-less tile.
        fullFrameHeight: 0,
    };
    const stats = {
        loginRequests: 0, loginSocketsClosedEarly: 0,
        controlAccepted: 0, relayAccepted: 0, tunnelMsgs: 0,
        controlUpgradeSeen: 0, relayUpgradeSeen: 0,
        openControl: new Set(), openRelay: new Set(),
    };
    let relayConn = null;
    let tunnelSeen = false;
    let pairTimer = null;
    // 最小桌面二进制帧（KvmSession._feedBinary/_handleCommand 消费）：
    //   cmd 7：屏幕尺寸 1920x1080；cmd 3：(0,0) 全帧 tile（假 JPEG）。
    //   cmd 6（客户端 refresh 请求）→ 回一帧新 tile，供首帧验证。
    let FAKE_JPEG;
    function makeFakeJpeg() {
        if (!cfg.fullFrameHeight) {
            const b = Buffer.alloc(200);
            b[0] = 0xFF; b[1] = 0xD8; b[2] = 0xFF;
            for (let i = 3; i < 200; i++) b[i] = (i * 7 + 13) & 0xFF;
            return b;
        }
        const sof = Buffer.alloc(19), pad = Buffer.alloc(5000);
        sof[0] = 0xFF; sof[1] = 0xC0; sof.writeUInt16BE(17, 2); sof[4] = 8;
        sof.writeUInt16BE(cfg.fullFrameHeight, 5); sof.writeUInt16BE(1920, 7); sof[9] = 3;
        sof[10] = 1; sof[11] = 0x11; sof[12] = 0;
        sof[13] = 2; sof[14] = 0x11; sof[15] = 0;
        sof[16] = 3; sof[17] = 0x11; sof[18] = 0;
        for (let i = 0; i < pad.length; i++) pad[i] = (i * 17 + 3) & 0xFF;
        return Buffer.concat([Buffer.from([0xFF, 0xD8]), sof, Buffer.from([0xFF, 0xD9]), pad]);
    }
    function cmd7Frame() {
        const b = Buffer.alloc(8);
        b.writeUInt16BE(7, 0); b.writeUInt16BE(8, 2); b.writeUInt16BE(1920, 4); b.writeUInt16BE(1080, 6);
        return b;
    }
    function cmd3TileFrame() {
        const size = 8 + FAKE_JPEG.length;
        const b = Buffer.alloc(size);
        b.writeUInt16BE(3, 0); b.writeUInt16BE(size, 2); b.writeUInt16BE(0, 4); b.writeUInt16BE(0, 6);
        FAKE_JPEG.copy(b, 8);
        return b;
    }
    function sendPairSequence(conn) {
        if (!conn) return;
        // cfg may be changed after startFakeMc for each scenario.
        FAKE_JPEG = makeFakeJpeg();
        try { conn.sendText('c'); } catch (e) {} // 配对信号（KvmSession._onRelay 'c' 分支）
        setTimeout(() => { try { conn.sendBinary(cmd7Frame()); } catch (e) {} }, 10);
        setTimeout(() => { try { conn.sendBinary(cmd3TileFrame()); } catch (e) {} }, 20);
    }
    const maybePair = () => {
        if (!relayConn || !tunnelSeen) return;
        if (pairTimer) clearTimeout(pairTimer);
        pairTimer = setTimeout(() => {
            sendPairSequence(relayConn);
        }, cfg.pairDelayMs);
        if (pairTimer.unref) pairTimer.unref();
    };

    const server = https.createServer({ cert, key }, (req, res) => {
        if (req.method === 'POST' && req.url === '/login') {
            stats.loginRequests += 1;
            let responded = false;
            req.socket.on('close', () => { if (!responded) stats.loginSocketsClosedEarly += 1; });
            req.resume();
            req.on('end', () => {
                setTimeout(() => {
                    responded = true;
                    if (res.writableEnded || req.socket.destroyed) return;
                    res.writeHead(200, { 'Set-Cookie': ['xid=fake-xid-1; Path=/'], 'Content-Type': 'text/plain' });
                    res.end('ok');
                }, cfg.loginDelayMs);
            });
            return;
        }
        res.writeHead(404); res.end();
    });

    server.on('upgrade', (req, socket, head) => {
        const isControl = req.url.startsWith('/control.ashx');
        const isRelay = req.url.startsWith('/meshrelay.ashx');
        if (!isControl && !isRelay) { socket.destroy(); return; }
        if (isControl) stats.controlUpgradeSeen += 1; else stats.relayUpgradeSeen += 1;
        const delay = isControl ? cfg.controlDelayMs : cfg.relayDelayMs;
        let gone = false;
        socket.on('close', () => { gone = true; });
        setTimeout(() => {
            if (gone || socket.destroyed) return;
            const accept = acceptKey(req.headers['sec-websocket-key']);
            socket.write(
                'HTTP/1.1 101 Switching Protocols\r\n' +
                'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
                'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n');
            if (head && head.length) socket.unshift(head);
            if (isControl) {
                stats.controlAccepted += 1;
                const conn = wrapSocket(socket, (text) => {
                    let m; try { m = JSON.parse(text); } catch (e) { return; }
                    if (m.action === 'authcookie') {
                        setTimeout(() => conn.sendText(JSON.stringify({ action: 'authcookie', cookie: 'auth-fake', rcookie: 'r-fake' })), cfg.authcookieDelayMs);
                    } else if (m.action === 'nodes') {
                        setTimeout(() => conn.sendText(JSON.stringify({ action: 'nodes', nodes: { 'mesh//fake': [{ _id: cfg.nodeid }] } })), cfg.nodesDelayMs);
                    } else if (m.action === 'msg' && m.type === 'tunnel') {
                        stats.tunnelMsgs += 1;
                        tunnelSeen = true;
                        maybePair();
                    }
                }, () => { stats.openControl.delete(conn); });
                stats.openControl.add(conn);
            } else {
                stats.relayAccepted += 1;
                const conn = wrapSocket(socket, () => {}, () => { stats.openRelay.delete(conn); if (relayConn === conn) relayConn = null; },
                    (bin) => {
                        // 客户端二进制命令：cmd 6（refresh）→ 回一帧新 tile，
                        // 供 KvmSession.settleInitialFrame/refresh 验证。
                        if (bin && bin.length >= 4) {
                            const cmd = bin.readUInt16BE(0);
                            if (cmd === 6) setTimeout(() => { try { conn.sendBinary(cmd3TileFrame()); } catch (e) {} }, 20);
                        }
                    });
                relayConn = conn;
                stats.openRelay.add(conn);
                maybePair();
            }
        }, delay);
    });

    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const port = server.address().port;
            resolve({
                server, cfg, stats,
                base: 'https://127.0.0.1:' + port,
                async close() {
                    if (pairTimer) clearTimeout(pairTimer);
                    for (const c of [...stats.openControl, ...stats.openRelay]) { try { c.socket.destroy(); } catch (e) {} }
                    await new Promise((r) => server.close(r));
                },
            });
        });
    });
}

module.exports = { startFakeMc };
