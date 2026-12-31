'use strict';
/* gate4 反馈隔离全链：公开表单适配 -> mount /api/feedback -> feedback-core
 * 落盘/台账 -> 8451 契约 relay -> 本地 SMTP 收件箱（真 SMTP 协议落 maildir）。
 * 断言编号五处一致：响应/落盘/台账/relay reference+Idempotency-Key/邮件头。
 * relay 失败明示 502 RELAY_FAILED 且编号不变，恢复后补发同号进收件箱。
 * 全程回环隔离、合成收件域，不发真邮件、不含真实邮箱。 */
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate4-feedback-'));
const inboxDir = path.join(tmp, 'inbox'); fs.mkdirSync(inboxDir);
let pass = 0;
const ok = (name, cond) => { assert.ok(cond, name); pass++; console.log('PASS', name); };

// ---- 本地 SMTP 收件箱（真协议，落 maildir 文件）----
let mailSeq = 0;
const smtp = net.createServer((sock) => {
  let buf = '', inData = false, data = '';
  sock.write('220 gate4.local ESMTP\r\n');
  sock.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
      if (inData) {
        if (line === '.') {
          inData = false;
          fs.writeFileSync(path.join(inboxDir, 'mail-' + (++mailSeq) + '.eml'), data);
          data = '';
          sock.write('250 OK queued\r\n');
        } else data += line.replace(/^\.\./, '.') + '\r\n';
        continue;
      }
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 gate4.local\r\n');
      else if (cmd === 'MAIL' || cmd === 'RCPT' || cmd === 'RSET') sock.write('250 OK\r\n');
      else if (cmd === 'DATA') { inData = true; sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
      else if (cmd === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
      else sock.write('502 command not implemented\r\n');
    }
  });
});
function smtpDeliver(from, to, text) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(smtp.address().port, '127.0.0.1');
    let buf = '', step = 0;
    const steps = [null, 'EHLO gate4-relay\r\n', 'MAIL FROM:<' + from + '>\r\n',
      'RCPT TO:<' + to + '>\r\n', 'DATA\r\n',
      text.replace(/\r?\n/g, '\r\n') + '\r\n.\r\n', 'QUIT\r\n'];
    sock.on('error', reject);
    sock.on('data', (d) => {
      buf += d.toString('utf8'); let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
        const code = parseInt(line.slice(0, 3), 10);
        if (code >= 400) { sock.destroy(); return reject(new Error('smtp ' + line)); }
        if (step === 5) { sock.end(); return resolve(true); }
        step++; if (steps[step]) sock.write(steps[step]);
      }
    });
  });
}

// ---- 8451 契约 relay（可编程失败；成功真投 SMTP 收件箱）----
let relayMode = 'ok'; const relaySeen = [];
const relay = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    const j = JSON.parse(body || '{}');
    relaySeen.push({ reference: j.reference, idem: req.headers['idempotency-key'],
                     auth: /^Bearer .+/.test(req.headers.authorization || '') });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (relayMode === 'fail') return send(502, { ok: false, code: 'upstream-down' });
    const text = ['From: qfremote-feedback@gate4.local', 'To: ' + j.to,
      'Subject: ' + j.subject, 'X-QFRemote-Feedback-Id: ' + j.reference, '',
      j.description || '', '反馈编号：' + j.reference].join('\n');
    try { await smtpDeliver('qfremote-feedback@gate4.local', j.to, text); }
    catch (e) { return send(502, { ok: false, code: 'smtp-failed' }); }
    return send(202, { ok: true, id: j.reference, state: 'accepted' });
  });
});

function listen(srv) { return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port))); }
async function post(port, payload, headers) {
  const res = await fetch('http://127.0.0.1:' + port + '/api/feedback', {
    method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

(async () => {
  await listen(smtp);
  const relayPort = await listen(relay);
  process.env.QFR_FEEDBACK_MOUNT_ENABLED = '1';
  process.env.QFR_FEEDBACK_FORM_ENABLED = '1';
  process.env.QFR_FEEDBACK_RELAY_ENABLED = '1';
  process.env.QFR_FEEDBACK_RELAY_URL = 'http://127.0.0.1:' + relayPort + '/relay';
  process.env.QFR_FEEDBACK_RELAY_TO = 'inbox@example.invalid';
  process.env.QFR_FEEDBACK_RELAY_API_KEY = 'gate4-isolation-key';

  const { createMounts } = require('../mount-candidates.cjs');
  const dataDir = path.join(tmp, 'data'); fs.mkdirSync(dataDir);
  const mounts = createMounts({ dataDir, env: process.env, resolveAuth: async () => null,
    sendJson: (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); },
    readJsonBody: async () => ({}), log: () => {} });
  ok('mount feedback state on', mounts.state.feedback === true && !mounts.state.errors.feedback);
  ok('relay purge available', mounts.state.feedbackPurge === true);

  const app = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://localhost').pathname;
    if (await mounts.handle(req, res, p)) return;
    res.writeHead(404); res.end('{}');
  });
  const appPort = await listen(app);
  const adapter = require('./feedback-form-adapter.js');

  // 1) 表单全链同号进真收件箱
  const view = await adapter.submitFeedback({
    endpoint: 'http://127.0.0.1:' + appPort + '/api/feedback',
    payload: { content: 'gate4 隔离全链反馈', contact: '', platform: 'website',
               source: 'official-help', appVersion: '3.0.0-candidate' },
  });
  ok('form accepted with id', view.state === 'accepted' && !!view.displayId);
  const id = view.displayId;
  const store = fs.readFileSync(path.join(dataDir, 'feedback', 'feedback.jsonl'), 'utf8');
  const ledger = fs.readFileSync(path.join(dataDir, 'feedback', 'feedback-ledger.jsonl'), 'utf8');
  ok('store same id', store.includes('"id":"' + id + '"'));
  ok('ledger same id accepted', ledger.includes('"reference":"' + id + '"') && ledger.includes('relay-accepted'));
  ok('relay reference+idem same id', relaySeen[0].reference === id && relaySeen[0].idem === id && relaySeen[0].auth);
  const mails = fs.readdirSync(inboxDir).map((f) => fs.readFileSync(path.join(inboxDir, f), 'utf8'));
  ok('inbox mail header same id', mails.length === 1 && mails[0].includes('X-QFRemote-Feedback-Id: ' + id));
  ok('inbox mail body same id', mails[0].includes('反馈编号：' + id));
  const look = await adapter.lookupFeedback({
    endpoint: 'http://127.0.0.1:' + appPort + '/api/feedback', id,
    claimToken: view.claimToken,
  });
  ok('lookup same id relayed', look.state === 'found' && look.displayId === id && look.relayStatus === 'relayed-same-id');

  // 2) relay 失败 -> 502 明示、编号不变、适配层认号
  relayMode = 'fail';
  const r2 = await post(appPort, { content: 'gate4 relay 失败件', platform: 'website' });
  ok('relay fail HTTP 502', r2.status === 502);
  ok('relay fail code explicit', r2.body.ok === false && r2.body.code === 'RELAY_FAILED' && r2.body.relayStatus === 'relay-failed');
  ok('relay fail same id fields', r2.body.id === r2.body.feedbackId && r2.body.id === r2.body.reference);
  const view2 = adapter.submitView(r2.body);
  ok('adapter keeps id on 502', view2.displayId === r2.body.id && view2.state === 'recorded-relay-pending');
  const mailsAfterFail = fs.readdirSync(inboxDir).length;
  ok('no mail on relay fail', mailsAfterFail === 1);

  // 3) relay 恢复补发同号进收件箱
  relayMode = 'ok';
  const retry = await mounts.feedbackRelay().retryRelay(r2.body.id, { isAdmin: true });
  ok('retry same id relayed', retry.ok && retry.id === r2.body.id && retry.relayStatus === 'relayed-same-id');
  const mails2 = fs.readdirSync(inboxDir).map((f) => fs.readFileSync(path.join(inboxDir, f), 'utf8'));
  ok('retry mail in inbox same id', mails2.length === 2 && mails2.some((m) => m.includes('X-QFRemote-Feedback-Id: ' + r2.body.id)));

  // 4) 表单默认关：新实例无 env 开关 -> 403 closed 零落盘
  delete process.env.QFR_FEEDBACK_FORM_ENABLED;
  delete process.env.QFR_FEEDBACK_RELAY_ENABLED;
  const data2 = path.join(tmp, 'data2'); fs.mkdirSync(data2);
  const mounts2 = createMounts({ dataDir: data2, env: process.env, resolveAuth: async () => null,
    sendJson: (res, code, obj) => { res.writeHead(code); res.end(JSON.stringify(obj)); },
    readJsonBody: async () => ({}), log: () => {} });
  const app2 = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://localhost').pathname;
    if (await mounts2.handle(req, res, p)) return;
    res.writeHead(404); res.end('{}');
  });
  const app2Port = await listen(app2);
  const r4 = await post(app2Port, { content: 'closed form probe' });
  ok('form closed by default 403', r4.status === 403 && r4.body.code === 'FEEDBACK_FORM_CLOSED');
  ok('closed form zero store', !fs.existsSync(path.join(data2, 'feedback', 'feedback.jsonl')));

  // 5) 公开面无真实邮箱：表单资产/适配层/帮助页无邮箱形态
  const pub = ['website/official/assets/feedback-form.js',
               'server/ext/feedback/feedback-form-adapter.js']
    .map((f) => fs.readFileSync(path.join(__dirname, '..', '..', '..', f), 'utf8')).join('\n');
  ok('public assets no email address', !/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(pub));

  app.close(); app2.close(); relay.close(); smtp.close();
  console.log('gate4 chain ' + pass + '/' + pass + ' PASS');
})().catch((e) => { console.error('FAIL', e && e.stack || e); process.exit(1); });
