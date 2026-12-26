'use strict';

// Copies qf-host-receipt.js into a directory the parent already confirmed
// the controlled computer's MeshAgent will load. A copy is not a receipt.
// loaded, hooked and executed stay false until that process actually
// requires the file and injectInput returns executed:true.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MODULE_NAME = 'qf-host-receipt.js';
const STAMP_NAME = 'qf-host-receipt.stamp.json';

const BUILTIN_FORBIDDEN = [
    '/opt/qfremote-ext',
    '/opt/qfremote-bridge',
    '/opt/qfremote-friends',
    '/opt/qfremote-register',
    '/opt/qfremote-product-session',
];

function fail(code) {
    return { ok: false, code, loaded: false, hooked: false, executed: false, receipt: false };
}

function contained(child, parent) {
    if (!child || !parent) return false;
    const c = path.resolve(child);
    const r = path.resolve(parent);
    if (c === r) return true;
    const prefix = r.endsWith(path.sep) ? r : r + path.sep;
    return c.startsWith(prefix);
}

function forbiddenRoots(extra) {
    const roots = BUILTIN_FORBIDDEN.slice();
    if (extra && typeof extra.bridgeSrc === 'string' && extra.bridgeSrc) roots.push(extra.bridgeSrc);
    if (extra && typeof extra.extDir === 'string' && extra.extDir) roots.push(extra.extDir);
    return roots;
}

// Node's JS realpath on Windows leaves a directory junction path unresolved;
// the native implementation returns the real target. Containment must use the
// target, otherwise a junction outside the bridge can silently write inside it.
function realPath(file) {
    const realpath = fs.realpathSync.native || fs.realpathSync;
    return realpath(file);
}

function isForbidden(abs, extra) {
    for (const root of forbiddenRoots(extra)) {
        if (contained(abs, root)) return true;
        try {
            if (fs.existsSync(root)) {
                const real = realPath(root);
                if (contained(abs, real)) return true;
            }
        } catch (e) { /* missing root is still matched by the literal prefix */ }
    }
    return false;
}

function resolveDest(destDir) {
    const st = fs.lstatSync(destDir);
    if (st.isSymbolicLink() || st.isDirectory()) return realPath(destDir);
    return null;
}

function installHostReceipt({ src, destDir, bridgeSrc, extDir } = {}) {
    const extra = { bridgeSrc, extDir };
    if (typeof destDir !== 'string' || !destDir.trim() || !path.isAbsolute(destDir)) {
        return fail('HOST_MODULE_DIR_REQUIRED');
    }
    if (isForbidden(destDir, extra)) return fail('HOST_DEST_FORBIDDEN');
    let dest;
    try { dest = resolveDest(destDir); }
    catch (e) { return fail('HOST_MODULE_DIR_REQUIRED'); }
    if (!dest) return fail('HOST_MODULE_DIR_REQUIRED');
    if (isForbidden(dest, extra)) return fail('HOST_DEST_FORBIDDEN');
    let destStat;
    try { destStat = fs.statSync(dest); }
    catch (e) { return fail('HOST_MODULE_DIR_REQUIRED'); }
    if (!destStat.isDirectory()) return fail('HOST_MODULE_DIR_REQUIRED');
    if (typeof src !== 'string' || path.basename(src) !== MODULE_NAME) return fail('HOST_SRC_MISSING');
    let srcStat;
    try { srcStat = fs.statSync(src); }
    catch (e) { return fail('HOST_SRC_MISSING'); }
    if (!srcStat.isFile()) return fail('HOST_SRC_MISSING');

    const incoming = crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex');
    const target = path.join(dest, MODULE_NAME);
    let action = 'installed';
    if (fs.existsSync(target)) {
        const prev = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
        action = prev === incoming ? 'unchanged' : 'updated';
    }
    if (action !== 'unchanged') {
        const tmp = target + '.tmp-' + process.pid;
        fs.copyFileSync(src, tmp);
        fs.chmodSync(tmp, 0o644);
        fs.renameSync(tmp, target);
    }
    const stamp = {
        module: MODULE_NAME,
        sha256: incoming,
        loaded: false,
        hooked: false,
        executed: false,
        receipt: false,
    };
    const stampPath = path.join(dest, STAMP_NAME);
    const stampTmp = stampPath + '.tmp-' + process.pid;
    fs.writeFileSync(stampTmp, JSON.stringify(stamp) + '\n', { mode: 0o644 });
    fs.renameSync(stampTmp, stampPath);
    const disk = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
    if (disk.loaded !== false || disk.hooked !== false || disk.executed !== false || disk.receipt !== false) {
        return fail('HOST_STAMP_REFUSED');
    }
    return {
        ok: true,
        action,
        sha256: incoming,
        loaded: false,
        hooked: false,
        executed: false,
        receipt: false,
        module: MODULE_NAME,
    };
}

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--src') out.src = argv[++i];
        else if (a === '--dest') out.destDir = argv[++i];
        else if (a === '--bridge-src') out.bridgeSrc = argv[++i];
        else if (a === '--ext-dir') out.extDir = argv[++i];
        else return null;
    }
    return out;
}

if (require.main === module) {
    const args = parseArgs(process.argv.slice(2));
    const result = args ? installHostReceipt(args) : fail('HOST_MODULE_DIR_REQUIRED');
    process.stdout.write(JSON.stringify(result) + '\n');
    if (!result.ok) process.exitCode = 2;
}

module.exports = { installHostReceipt, MODULE_NAME, STAMP_NAME };
