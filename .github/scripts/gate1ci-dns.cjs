'use strict';
// Minimal DNS: app.qfremote.top -> 10.0.2.2 (emulator host alias),
// everything else forwarded to 8.8.8.8.
const dgram = require('dgram');
const srv = dgram.createSocket('udp4');
srv.on('message', (msg, rinfo) => {
  try {
    let off = 12; const labels = [];
    while (msg[off] !== 0) { const len = msg[off]; labels.push(msg.subarray(off + 1, off + 1 + len).toString()); off += len + 1; }
    const name = labels.join('.').toLowerCase();
    const qtype = msg.readUInt16BE(off + 1);
    if (name === 'app.qfremote.top' && qtype === 1) {
      const header = Buffer.alloc(12);
      msg.copy(header, 0, 0, 2); header.writeUInt16BE(0x8180, 2);
      header.writeUInt16BE(1, 4); header.writeUInt16BE(1, 6);
      const question = msg.subarray(12, off + 5);
      const answer = Buffer.concat([
        Buffer.from([0xc0, 0x0c]), Buffer.from([0, 1, 0, 1]),
        Buffer.from([0, 0, 0, 60]), Buffer.from([0, 4]),
        Buffer.from([10, 0, 2, 2]),
      ]);
      srv.send(Buffer.concat([header, question, answer]), rinfo.port, rinfo.address);
      return;
    }
    const fwd = dgram.createSocket('udp4');
    fwd.on('message', (resp) => { srv.send(resp, rinfo.port, rinfo.address); fwd.close(); });
    fwd.on('error', () => fwd.close());
    fwd.send(msg, 53, '1.1.1.1');
    setTimeout(() => { try { fwd.close(); } catch {} }, 4000);
  } catch (e) { console.error('dns', e.message); }
});
srv.on('error', e => { console.error('dns bind error', e.message); process.exit(1); });
srv.bind(5353, '0.0.0.0', () => console.log('gate1ci dns listening 5353'));
