'use strict';
/* gate4 授权测试箱同号见证（隔离候选，未部署生产、未开公开表单）。
 * 目的：噜噜要求「表单=响应=落盘=relay=邮件同号」见证，收件只能是
 * 授权测试箱、非生产邮箱。本脚本自带回环 SMTP 测试箱（真 SMTP 协议
 * 落 .eml），relay 桩与 SMTP 两层都只认授权测试箱地址：
 *   - 授权地址由 QFR_FEEDBACK_TESTBOX_TO 指定，默认
 *     gate4-testbox@qfremote.test；只接受 .test/.invalid/.local
 *     保留域，真实域一律拒绝启动（防误投生产/真人邮箱）。
 *   - relay 收到非授权 to -> 403 TESTBOX_RECIPIENT_NOT_AUTHORIZED，零投递；
 *   - SMTP RCPT 非授权地址 -> 550，零落盘。
 * 真实授权非生产邮箱（如运维自有测试箱）的投递不在本脚本内冒充：
 * 那一步须由持有该邮箱的运维用真实发信通道投递同一编号并回读收件箱，
 * 见 TESTBOX-WITNESS.md。本脚本证明的是同号链与测试箱守门。
 * 输出 WITNESS_JSON 一行：各腿提取到的编号逐字列出，可独立复核。 */
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const AUTHORIZED_TO = process.env.QFR_FEEDBACK_TESTBOX_TO || 'gate4-testbox@qfremote.test';
if (!/@[A-Za-z0-9.-]+\.(test|invalid|local)$/.test(AUTHORIZED_TO)) {
  console.error('FAIL authorized testbox must use a reserved test domain (.test/.invalid/.local), got non-test recipient; refusing to run');
  process.exit(2);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate4-testbox-'));
const inboxDir = path.join(tmp, 'testbox'); fs.mkdirSync(inboxDir);
let pass = 0;
const ok = (name, cond) => { assert.ok(cond, name); pass++; console.log('PASS', name); };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- 授权测试箱：回环 SMTP，只收授权地址，真协议落 .eml ----
let mailSeq = 0; const rcptSeen = [];
const smtp = net.createServer((sock) => {
  let buf = '', inData = false, data = '', rcpt = null;
  sock.write('220 testbox.local ESMTP\r\n');
  sock.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
      if (inData) {
        if (line === '.') {
          inData = false;
          fs.writeFileSync(path.join(inboxDir, 'mail-' + (++mailSeq) + '.eml'), data);
          data = ''; sock.write('250 OK queued\r\n');
        } else data += line.replace(/^\.\./, '.') + '\r\n';
        continue;
      }
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 testbox.local\r\n');
      else if (cmd === 'MAIL' || cmd === 'RSET') sock.write('250 OK\r\n');
      else if (cmd === 'RCPT') {
        rcpt = (line.match(/<([^>]+)>/) || [])[1] || '';
        rcptSeen.push(rcpt);
        if (rcpt === AUTHORIZED_TO) sock.write('250 OK\r\n');
        else sock.write('550 recipient not authorized testbox\r\n');
      }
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

// ---- 8451 契约 relay 桩：只投授权测试箱，可编程失败 ----
let relayMode = 'ok'; const relaySeen = [];
const relay = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    const j = JSON.parse(body || '{}');
    relaySeen.push({ to: j.to, reference: j.reference,
      idem: req.headers['idempotency-key'],
      auth: /^Bearer .+/.test(req.headers.authorization || '') });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (j.to !== AUTHORIZED_TO) {
      return send(403, { ok: false, code: 'TESTBOX_RECIPIENT_NOT_AUTHORIZED' });
    }
    if (req.headers['idempotency-key'] !== j.reference) {
      return send(400, { ok: false, code: 'IDEMPOTENCY_MISMATCH' });
    }
    if (relayMode === 'fail') return send(502, { ok: false, code: 'upstream-down' });
    const text = ['From: qfremote-feedback@qfremote.test', 'To: ' + j.to,
      'Subject: ' + j.subject, 'X-QFRemote-Feedback-Id: ' + j.reference, '',
      j.description || '', '反馈编号：' + j.reference].join('\n');
    try { await smtpDeliver('qfremote-feedback@qfremote.test', j.to, text); }
    catch (e) { return send(502, { ok: false, code: 'smtp-failed' }); }
    return send(202, { ok: true, id: j.reference, state: 'accepted' });
  });
});
function listen(srv) { return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port))); }
const readJsonl = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const mailFiles = () => fs.readdirSync(inboxDir).sort()
  .map((f) => ({ file: f, text: fs.readFileSync(path.join(inboxDir, f), 'utf8') }));

(async () => {
  await listen(smtp);
  const relayPort = await listen(relay);
  process.env.QFR_FEEDBACK_MOUNT_ENABLED = '1';
  process.env.QFR_FEEDBACK_FORM_ENABLED = '1'; // 仅本隔离进程内开，生产默认关不变
  process.env.QFR_FEEDBACK_RELAY_ENABLED = '1';
  process.env.QFR_FEEDBACK_RELAY_URL = 'http://127.0.0.1:' + relayPort + '/relay';
  process.env.QFR_FEEDBACK_RELAY_TO = AUTHORIZED_TO;
  process.env.QFR_FEEDBACK_RELAY_API_KEY = 'gate4-testbox-isolated-key';

  const { createMounts } = require('../mount-candidates.cjs');
  const dataDir = path.join(tmp, 'data'); fs.mkdirSync(dataDir);
  const mounts = createMounts({ dataDir, env: process.env, resolveAuth: async () => null,
    sendJson: (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); },
    readJsonBody: async () => ({}), log: () => {} });
  ok('mount feedback on (isolated process only)', mounts.state.feedback === true && !mounts.state.errors.feedback);
  const app = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://localhost').pathname;
    if (await mounts.handle(req, res, p)) return;
    res.writeHead(404); res.end('{}');
  });
  const appPort = await listen(app);
  const adapter = require('./feedback-form-adapter.js');
  const endpoint = 'http://127.0.0.1:' + appPort + '/api/feedback';

  // 1) 表单提交，捕获原始响应三字段 + 表单显示号
  let rawStatus = null, rawBody = null;
  const capturingFetch = async (url, init) => {
    const res = await fetch(url, init);
    rawStatus = res.status;
    const text = await res.text();
    rawBody = JSON.parse(text);
    return { json: async () => rawBody };
  };
  const view = await adapter.submitFeedback({ endpoint, fetchImpl: capturingFetch,
    payload: { content: 'gate4 授权测试箱同号见证', contact: '', platform: 'website',
               source: 'official-help', appVersion: '3.0.0-candidate' } });
  const id = view.displayId;
  ok('form display id present', view.state === 'accepted' && !!id);
  ok('response three fields same id', rawStatus === 200 && rawBody.id === id &&
     rawBody.feedbackId === id && rawBody.reference === id);

  // 2) 落盘 + 台账逐行解析同号
  const storeRows = readJsonl(path.join(dataDir, 'feedback', 'feedback.jsonl'));
  const ledgerRows = readJsonl(path.join(dataDir, 'feedback', 'feedback-ledger.jsonl'));
  const storeRow = storeRows.find((r) => r.id === id);
  const ledgerRow = ledgerRows.filter((r) => r.reference === id).pop();
  ok('store row same id', !!storeRow);
  ok('ledger row same id relay-accepted', !!ledgerRow &&
     JSON.stringify(ledgerRow).includes('relay-accepted'));

  // 3) relay 请求同号且只投授权测试箱
  const relayRow = relaySeen.find((r) => r.reference === id);
  ok('relay reference+idem same id, bearer present',
     !!relayRow && relayRow.idem === id && relayRow.auth === true);
  ok('relay recipient is authorized testbox only', relayRow.to === AUTHORIZED_TO);

  // 4) 测试箱邮件头/正文/收件人同号
  const mails = mailFiles();
  const mail = mails.find((m) => m.text.includes('X-QFRemote-Feedback-Id: ' + id));
  ok('testbox mail header same id', mails.length === 1 && !!mail);
  ok('testbox mail body same id', mail.text.includes('反馈编号：' + id));
  ok('testbox mail To is authorized testbox', mail.text.includes('To: ' + AUTHORIZED_TO));
  ok('smtp RCPT only authorized testbox', rcptSeen.length === 1 && rcptSeen[0] === AUTHORIZED_TO);

  // 5) 同号查询
  const look = await adapter.lookupFeedback({ endpoint, id, claimToken: view.claimToken });
  ok('lookup same id relayed', look.state === 'found' && look.displayId === id &&
     look.relayStatus === 'relayed-same-id');

  // 6) 非授权收件人直探 relay：403 零投递（防误投生产/真人）
  const probe = await fetch('http://127.0.0.1:' + relayPort + '/relay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json',
               Authorization: 'Bearer gate4-testbox-isolated-key',
               'Idempotency-Key': id },
    body: JSON.stringify({ to: 'someone@qfremote.top', reference: id,
      subject: 'probe', description: 'unauthorized recipient probe' }),
  });
  const probeBody = await probe.json().catch(() => null);
  ok('unauthorized recipient rejected 403', probe.status === 403 &&
     probeBody && probeBody.code === 'TESTBOX_RECIPIENT_NOT_AUTHORIZED');
  ok('unauthorized probe zero new mail', mailFiles().length === 1);

  // 7) relay 失败 502 同号、零新邮件；恢复补发同号进测试箱
  relayMode = 'fail';
  const r2res = await fetch(endpoint, { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'gate4 测试箱 relay 失败件', platform: 'website' }) });
  const r2 = await r2res.json();
  ok('relay fail HTTP 502 explicit', r2res.status === 502 && r2.ok === false &&
     r2.code === 'RELAY_FAILED' && r2.relayStatus === 'relay-failed');
  ok('relay fail three fields same id', r2.id === r2.feedbackId && r2.id === r2.reference);
  ok('no mail on relay fail', mailFiles().length === 1);
  relayMode = 'ok';
  const retry = await mounts.feedbackRelay().retryRelay(r2.id, { isAdmin: true });
  ok('retry same id relayed', retry.ok && retry.id === r2.id &&
     retry.relayStatus === 'relayed-same-id');
  ok('retry mail in testbox same id', mailFiles().length === 2 &&
     mailFiles().some((m) => m.text.includes('X-QFRemote-Feedback-Id: ' + r2.id)));

  const witness = {
    kind: 'gate4-authorized-testbox-same-id-witness',
    at: new Date().toISOString(),
    authorizedTestbox: AUTHORIZED_TO,
    productionMailboxUsed: false,
    publicFormProductionOpened: false,
    legs: {
      formDisplayId: id,
      response: { status: rawStatus, id: rawBody.id, feedbackId: rawBody.feedbackId,
                  reference: rawBody.reference, relayStatus: rawBody.relayStatus },
      store: { id: storeRow.id, sha256: sha(JSON.stringify(storeRow)) },
      ledger: { reference: ledgerRow.reference, sha256: sha(JSON.stringify(ledgerRow)) },
      relay: { to: relayRow.to, reference: relayRow.reference,
               idempotencyKey: relayRow.idem, bearerPresent: relayRow.auth },
      testboxMail: { file: mail.file, to: AUTHORIZED_TO,
        headerId: (mail.text.match(/X-QFRemote-Feedback-Id: (\S+)/) || [])[1],
        bodyId: (mail.text.match(/反馈编号：(\S+)/) || [])[1],
        sha256: sha(mail.text) },
      lookup: { displayId: look.displayId, relayStatus: look.relayStatus },
      relayFail502: { id: r2.id, code: r2.code, retrySameId: retry.id },
      unauthorizedRecipientProbe: { status: probe.status, code: probeBody.code,
                                    mailCountAfter: 1 },
    },
    allLegsSameId: [id, rawBody.id, rawBody.feedbackId, rawBody.reference,
      storeRow.id, ledgerRow.reference, relayRow.reference, relayRow.idem,
      (mail.text.match(/X-QFRemote-Feedback-Id: (\S+)/) || [])[1],
      look.displayId].every((v) => v === id),
  };
  ok('ALL LEGS SAME ID', witness.allLegsSameId === true);
  console.log('WITNESS_JSON ' + JSON.stringify(witness));
  console.log('gate4 testbox witness ' + pass + '/' + pass + ' PASS');
  app.close(); relay.close(); smtp.close();
})().catch((e) => { console.error('FAIL', e && e.stack || e); process.exit(1); });
