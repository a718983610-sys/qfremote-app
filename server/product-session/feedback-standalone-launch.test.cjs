'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');
const { startFeedbackStandalone } = require('./feedback-standalone-launch.cjs');
const { createStandalone } = require('./standalone.cjs');
const { PATH } = require('./feedback.cjs');

const repo = path.resolve(__dirname, '../..');
const origin = 'https://feedback-local.invalid';
const relay = 'https://relay-fixture.invalid/receive';
const id = '986f6bf8-7392-4dda-82f7-70f8e89c5274';

function credential(t, mode = 0o600) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-feedback-launch-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'feedback.json');
    fs.writeFileSync(file, JSON.stringify({
        origin,
        relayUrl: relay,
        apiKey: 'local-unit-fixture',
        recipient: 'review@example.invalid',
    }), { mode });
    fs.chmodSync(file, mode); // umask 0077 must not turn a negative fixture into a valid file.
    return file;
}

function body(nextId = id, description = '仅使用隔离回执，不发邮件。') {
    return Buffer.from(JSON.stringify({
        id: nextId, type: 'connection', title: '本地测试', description, contact: '', honey: '', attachment: null,
    }));
}

function post(port, bytes) {
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: '127.0.0.1', port, path: PATH, method: 'POST',
            headers: {
                host: 'feedback-local.invalid', origin, 'sec-fetch-site': 'same-origin',
                'x-forwarded-proto': 'https', 'content-type': 'application/json', 'content-length': bytes.length,
            },
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve([res.statusCode, JSON.parse(Buffer.concat(chunks))]));
        });
        req.on('error', reject);
        req.setTimeout(6000, () => req.destroy(Error('feedback launch timed out')));
        req.end(bytes);
    });
}

test('launcher refuses a public bind, a relative credential, and a loose file', (t) => {
    assert.throws(() => startFeedbackStandalone({ credentialFile: 'feedback.json' }), /FEEDBACK_CREDENTIAL_REFUSED/);
    assert.throws(() => startFeedbackStandalone({ credentialFile: '/tmp/feedback.json', host: '0.0.0.0' }), /FEEDBACK_LISTEN_REFUSED/);
    const loose = credential(t, 0o644);
    assert.throws(() => startFeedbackStandalone({ credentialFile: loose }), /FEEDBACK_CREDENTIAL_REFUSED/);
    const run = spawnSync(process.execPath, [
        path.join(repo, 'server/product-session/feedback-standalone-launch.cjs'),
        '--credential', 'feedback.json',
    ], { encoding: 'utf8' });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /FEEDBACK_CREDENTIAL_REFUSED/);
    assert.doesNotMatch(run.stdout + run.stderr, /DELIVERED/);
});

test('default standalone stays unconfigured, and inbox failure is not DELIVERED', async (t) => {
    const closed = createStandalone();
    closed.listen(0, '127.0.0.1');
    await once(closed, 'listening');
    t.after(() => { closed.closeAllConnections(); closed.close(); });
    const closedHit = await post(closed.address().port, body());
    assert.deepEqual(closedHit, [503, { ok: false, code: 'FEEDBACK_NOT_CONFIGURED' }]);

    const launchSrc = fs.readFileSync(path.join(__dirname, 'feedback-standalone-launch.cjs'), 'utf8');
    const standaloneSrc = fs.readFileSync(path.join(__dirname, 'standalone.cjs'), 'utf8');
    const main = standaloneSrc.slice(standaloneSrc.indexOf('if (require.main === module)'));
    assert.match(launchSrc, /confirmInbox: null/);
    assert.match(main, /createStandalone\(\)/);
    assert.doesNotMatch(main, /feedbackCredential/);

    t.mock.method(globalThis, 'fetch', async () => ({ status: 202 }));
    const file = credential(t);
    let checks = 0;
    const started = startFeedbackStandalone({
        credentialFile: file,
        confirmInbox: async () => {
            checks += 1;
            return { id, inbox: false };
        },
    });
    assert.equal(started.deliveredByDefault, false);
    started.server.listen(0, '127.0.0.1');
    await once(started.server, 'listening');
    t.after(() => { started.server.closeAllConnections(); started.server.close(); });
    const port = started.server.address().port;
    const bare = await new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port, path: PATH, method: 'POST' }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve([res.statusCode, JSON.parse(Buffer.concat(chunks))]));
        });
        req.on('error', reject);
        req.end();
    });
    assert.equal(bare[0], 403);
    assert.equal(bare[1].code, 'ACCESS_DENIED');
    assert.notEqual(bare[1].code, 'DELIVERED');

    const first = await post(port, body());
    assert.deepEqual(first, [202, { ok: true, code: 'RECEIVED', id }]);
    assert.equal(checks, 0);
    const second = await post(port, body());
    assert.equal(second[0], 202);
    assert.equal(second[1].code, 'RECEIVED');
    assert.notEqual(second[1].code, 'DELIVERED');
    assert.equal(checks, 1);
    const mismatch = startFeedbackStandalone({
        credentialFile: file,
        confirmInbox: async () => ({ id: '11111111-1111-4111-8111-111111111111', inbox: true }),
    });
    assert.equal(mismatch.deliveredByDefault, false);
});

test('a duplicate id and a relay miss are not DELIVERED', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => ({ status: 500 }));
    const file = credential(t);
    const missed = startFeedbackStandalone({
        credentialFile: file,
        confirmInbox: async () => ({ id, inbox: true }),
    });
    missed.server.listen(0, '127.0.0.1');
    await once(missed.server, 'listening');
    t.after(() => { missed.server.closeAllConnections(); missed.server.close(); });
    const failed = await post(missed.server.address().port, body());
    assert.equal(failed[0], 503);
    assert.equal(failed[1].code, 'NOT_DELIVERED');
    assert.notEqual(failed[1].code, 'DELIVERED');

    t.mock.method(globalThis, 'fetch', async () => ({ status: 202 }));
    const dup = startFeedbackStandalone({ credentialFile: file, confirmInbox: null });
    dup.server.listen(0, '127.0.0.1');
    await once(dup.server, 'listening');
    t.after(() => { dup.server.closeAllConnections(); dup.server.close(); });
    const port = dup.server.address().port;
    const accepted = await post(port, body());
    assert.equal(accepted[1].code, 'RECEIVED');
    const conflict = await post(port, body(id, '另一段隔离正文，仍然不发邮件。'));
    assert.equal(conflict[0], 409);
    assert.equal(conflict[1].code, 'INVALID_RECEIPT');
    assert.notEqual(conflict[1].code, 'DELIVERED');
});

test('inbox timeout does not become DELIVERED', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => ({ status: 202 }));
    const file = credential(t);
    const started = startFeedbackStandalone({
        credentialFile: file,
        confirmInbox: (reference, signal) => new Promise((resolve) => {
            signal.addEventListener('abort', () => resolve({ id: reference, inbox: true }), { once: true });
        }),
    });
    started.server.listen(0, '127.0.0.1');
    await once(started.server, 'listening');
    t.after(() => { started.server.closeAllConnections(); started.server.close(); });
    const port = started.server.address().port;
    assert.equal((await post(port, body()))[1].code, 'RECEIVED');
    const timed = await post(port, body());
    assert.notEqual(timed[0], 200);
    assert.notEqual(timed[1].code, 'DELIVERED');
    assert.equal(timed[1].code, 'RECEIVED');
});

test('feedback checklist names the launcher and keeps the public form closed', () => {
    const doc = fs.readFileSync(path.join(repo, 'docs/qf30-bot/12-feedback-deploy.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## 照单执行'));
    assert.ok(section.length > 100);
    assert.match(section, /node server\/product-session\/standalone\.cjs/);
    assert.match(section, /FEEDBACK_NOT_CONFIGURED/);
    assert.match(section, /node server\/product-session\/feedback-standalone-launch\.cjs --credential/);
    assert.match(section, /127\.0\.0\.1/);
    assert.match(section, /confirmInbox/);
    assert.match(section, /DELIVERED/);
    assert.match(section, /不重启 `qfremote-ext\.service`/);
    assert.match(section, /不重启 `qfremote-register\.service`/);
    assert.match(section, /server\/friends\/friends\.html/);
    assert.match(section, /官网反馈表单尚未开放/);
    assert.match(section, /0600/);
    assert.match(section, /ACCESS_DENIED/);
    assert.match(section, /INVALID_RECEIPT/);
    assert.match(section, /NOT_DELIVERED/);
    assert.match(section, /inbox: true/);
    assert.doesNotMatch(section, /已部署|已发布/);
    const help = fs.readFileSync(path.join(repo, 'website/official/help/index.html'), 'utf8');
    assert.match(help, /官网反馈表单尚未开放/);
    assert.doesNotMatch(help, /mailto:/);
});
