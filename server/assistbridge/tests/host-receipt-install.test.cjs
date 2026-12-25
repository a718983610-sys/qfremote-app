'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { installHostReceipt, MODULE_NAME, STAMP_NAME } = require('../host/install-host-receipt.js');
const { onHostFrame, tryInstall } = require('../host/qf-host-receipt.js');

const srcFile = path.resolve(__dirname, '../host/qf-host-receipt.js');
const repo = path.resolve(__dirname, '../../..');
const docPath = path.join(repo, 'docs/qf30-bot/15-receipt-delta.md');

function tmp() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-host-install-'));
}

test('host install refuses a missing, relative, bridge, or ext directory and does not mark executed', () => {
    const missing = installHostReceipt({ src: srcFile, destDir: '' });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'HOST_MODULE_DIR_REQUIRED');
    assert.equal(missing.executed, false);
    assert.equal(missing.loaded, false);
    assert.equal(missing.receipt, false);

    const relative = installHostReceipt({ src: srcFile, destDir: 'agent-modules' });
    assert.equal(relative.code, 'HOST_MODULE_DIR_REQUIRED');

    const bridge = tmp();
    fs.writeFileSync(path.join(bridge, 'bridge.js'), "'use strict';\n");
    const intoBridge = installHostReceipt({ src: srcFile, destDir: bridge, bridgeSrc: bridge });
    assert.equal(intoBridge.code, 'HOST_DEST_FORBIDDEN');
    assert.equal(fs.existsSync(path.join(bridge, MODULE_NAME)), false);

    const nested = path.join(bridge, 'nested');
    fs.mkdirSync(nested);
    const intoNested = installHostReceipt({ src: srcFile, destDir: nested, bridgeSrc: bridge });
    assert.equal(intoNested.code, 'HOST_DEST_FORBIDDEN');
    assert.equal(fs.existsSync(path.join(nested, MODULE_NAME)), false);

    const ext = tmp();
    const intoExt = installHostReceipt({ src: srcFile, destDir: ext, extDir: ext });
    assert.equal(intoExt.code, 'HOST_DEST_FORBIDDEN');

    const builtin = installHostReceipt({
        src: srcFile,
        destDir: '/opt/qfremote-ext/agent-modules',
        bridgeSrc: bridge,
    });
    assert.equal(builtin.code, 'HOST_DEST_FORBIDDEN');
    assert.equal(builtin.executed, false);
    assert.equal(fs.existsSync('/opt/qfremote-ext/agent-modules/' + MODULE_NAME), false);

    const linkParent = tmp();
    const link = path.join(linkParent, 'via-link');
    try { fs.symlinkSync(bridge, link); }
    catch (e) {
        // Windows without SeCreateSymbolicLinkPrivilege: a directory junction
        // is the same containment test (realpath escapes bridgeSrc).
        if (process.platform !== 'win32' || e.code !== 'EPERM') throw e;
        fs.symlinkSync(bridge, link, 'junction');
    }
    const viaLink = installHostReceipt({ src: srcFile, destDir: link, bridgeSrc: bridge });
    assert.equal(viaLink.code, 'HOST_DEST_FORBIDDEN');
    assert.equal(fs.existsSync(path.join(bridge, MODULE_NAME)), false);

    const notModule = path.join(linkParent, 'other.js');
    fs.copyFileSync(srcFile, notModule);
    const agent = path.join(linkParent, 'agent');
    fs.mkdirSync(agent);
    const badSrc = installHostReceipt({ src: notModule, destDir: agent, bridgeSrc: bridge });
    assert.equal(badSrc.code, 'HOST_SRC_MISSING');
    assert.equal(fs.existsSync(path.join(agent, MODULE_NAME)), false);
});

test('copying the host file is not an executed receipt, and an update stays unloaded', () => {
    const root = tmp();
    const bridge = path.join(root, 'bridge');
    const agent = path.join(root, 'agent-modules');
    fs.mkdirSync(bridge);
    fs.mkdirSync(agent);
    const first = installHostReceipt({ src: srcFile, destDir: agent, bridgeSrc: bridge, extDir: '/opt/qfremote-ext' });
    assert.equal(first.ok, true);
    assert.equal(first.action, 'installed');
    assert.equal(first.loaded, false);
    assert.equal(first.hooked, false);
    assert.equal(first.executed, false);
    assert.equal(first.receipt, false);
    assert.equal(first.qfHostReceipt, undefined);
    const installed = path.join(agent, MODULE_NAME);
    assert.equal(fs.readFileSync(installed, 'utf8'), fs.readFileSync(srcFile, 'utf8'));
    const stamp = JSON.parse(fs.readFileSync(path.join(agent, STAMP_NAME), 'utf8'));
    assert.equal(stamp.loaded, false);
    assert.equal(stamp.hooked, false);
    assert.equal(stamp.executed, false);
    assert.equal(stamp.receipt, false);
    assert.equal(stamp.sha256, first.sha256);
    assert.equal(fs.readdirSync(agent).some((name) => name.endsWith('.service')), false);

    const sender = require(installed);
    const mesh = { SendCommand() { throw new Error('copy must not send'); } };
    const hooked = tryInstall(mesh, () => ({ ok: true, status: 'SENT_ACCEPTED' }));
    assert.equal(hooked.hooked, false);
    assert.equal(sender.onHostFrame('SENT_ACCEPTED', () => ({ executed: true }), mesh), null);
    assert.equal(onHostFrame(JSON.stringify({ ok: true, host: true }), () => ({ executed: true }), mesh), null);
    const rejected = sender.handleHostOp(
        { type: 'qfHostOp', opId: 'copied' },
        () => ({ ok: true, status: 'SENT_ACCEPTED' }),
    );
    assert.equal(rejected.receipt.status, 'rejected');
    assert.equal(rejected.receipt.accepted, false);

    const again = installHostReceipt({ src: srcFile, destDir: agent, bridgeSrc: bridge });
    assert.equal(again.action, 'unchanged');
    assert.equal(again.loaded, false);
    assert.equal(again.executed, false);

    const edited = JSON.parse(fs.readFileSync(path.join(agent, STAMP_NAME), 'utf8'));
    edited.loaded = true;
    edited.executed = true;
    fs.writeFileSync(path.join(agent, STAMP_NAME), JSON.stringify(edited));
    const rewritten = installHostReceipt({ src: srcFile, destDir: agent, bridgeSrc: bridge });
    assert.equal(rewritten.action, 'unchanged');
    const kept = JSON.parse(fs.readFileSync(path.join(agent, STAMP_NAME), 'utf8'));
    assert.equal(kept.loaded, false);
    assert.equal(kept.executed, false);

    const nextSrc = path.join(root, MODULE_NAME);
    fs.writeFileSync(nextSrc, fs.readFileSync(srcFile, 'utf8') + '\n// stamp-only\n');
    const updated = installHostReceipt({ src: nextSrc, destDir: agent, bridgeSrc: bridge });
    assert.equal(updated.ok, true);
    assert.equal(updated.action, 'updated');
    assert.notEqual(updated.sha256, first.sha256);
    assert.equal(updated.loaded, false);
    assert.equal(updated.executed, false);
    assert.equal(updated.receipt, false);
    const after = JSON.parse(fs.readFileSync(path.join(agent, STAMP_NAME), 'utf8'));
    assert.equal(after.sha256, updated.sha256);
    assert.equal(after.loaded, false);
    delete require.cache[installed];
});

test('installer command refuses the bridge directory and prints no executed success', () => {
    const root = tmp();
    const bridge = path.join(root, 'bridge');
    fs.mkdirSync(bridge);
    const run = spawnSync(process.execPath, [
        path.join(repo, 'server/assistbridge/host/install-host-receipt.js'),
        '--src', srcFile,
        '--dest', bridge,
        '--bridge-src', bridge,
        '--ext-dir', '/opt/qfremote-ext',
    ], { encoding: 'utf8' });
    assert.equal(run.status, 2);
    const body = JSON.parse(run.stdout);
    assert.equal(body.ok, false);
    assert.equal(body.code, 'HOST_DEST_FORBIDDEN');
    assert.equal(body.executed, false);
    assert.equal(body.loaded, false);
    assert.equal(fs.existsSync(path.join(bridge, MODULE_NAME)), false);
    assert.doesNotMatch(run.stdout, /已部署|已发布/);
});

test('receipt delta checklist is executable and does not claim a live result', () => {
    const doc = fs.readFileSync(docPath, 'utf8');
    assert.match(doc, /node --check server\/assistbridge\/src\/bridge\.js/);
    assert.match(doc, /node --check server\/assistbridge\/src\/kvm\.js/);
    assert.match(doc, /node server\/assistbridge\/host\/install-host-receipt\.js/);
    assert.match(doc, /--bridge-src/);
    assert.match(doc, /--ext-dir \/opt\/qfremote-ext/);
    assert.match(doc, /不重启 `qfremote-ext\.service`/);
    assert.match(doc, /不重启 `qfremote-register\.service`/);
    assert.match(doc, /不重启登录垫片/);
    assert.match(doc, /不重启好友/);
    assert.match(doc, /server\/friends\/friends\.html/);
    assert.match(doc, /QFEXT_ACCOUNT_DELETE_EXECUTE/);
    assert.match(doc, /FAST_LANE_PRO_REQUIRED/);
    assert.match(doc, /ENTITLEMENT_UNAVAILABLE/);
    assert.match(doc, /SNAPSHOT_NOT_VIDEO/);
    assert.match(doc, /RECEIPT_NOT_HOST/);
    assert.match(doc, /0\/8/);
    assert.match(doc, /PENDING_PARENT_B2/);
    assert.match(doc, /BLOCKED_PREBUILD/);
    assert.match(doc, /待新版实拍/);
    assert.match(doc, /08-shot-slots\.md/);
    assert.match(doc, /没有真机结果/);
    assert.match(doc, /不要重拷/);
    assert.doesNotMatch(doc, /漏一个就不算完成/);
    assert.doesNotMatch(doc, /已部署|已发布/);
    assert.doesNotMatch(doc, /真机通过|真机结果：通过/);
});
