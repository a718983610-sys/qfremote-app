'use strict';

// Staging drill for the ext launcher. A pass is the log line
// native-login-assembly-ready, and not the unavailable / lea / relay failures.
// Fixture keys are generated in a temp directory and are not production keys.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { generateKeyPairSync } = require('node:crypto');
const { provisionNativeAuthorityKeys } = require('../product-session/native-authority-assembly.cjs');

const EXT = path.join(__dirname);
const SERVER = path.join(EXT, 'server.js');

function write0600(file, data) {
    fs.writeFileSync(file, data, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
}

function leaSigningMaterial() {
    const pair = generateKeyPairSync('ed25519');
    const pkcs8 = pair.privateKey.export({ format: 'der', type: 'pkcs8' });
    const spki = pair.publicKey.export({ format: 'der', type: 'spki' });
    return Buffer.concat([pkcs8.subarray(pkcs8.length - 32), spki.subarray(spki.length - 32)]).toString('base64');
}

function prepareFixture(root) {
    const dirs = ['data', 'lic', 'lea', 'mc', 'keys', 'storage', 'state', 'replay'];
    for (const name of dirs) fs.mkdirSync(path.join(root, name), { recursive: true, mode: 0o700 });
    write0600(path.join(root, 'lic', 'state.json'), JSON.stringify({
        version: 1, accounts: {}, keys: {}, keyStrHashes: {},
    }));
    const leaKey = path.join(root, 'lea-signing-key.b64');
    write0600(leaKey, leaSigningMaterial() + '\n');
    const signKey = path.join(root, 'native-signing.pem');
    const pair = generateKeyPairSync('ed25519');
    write0600(signKey, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    provisionNativeAuthorityKeys(path.join(root, 'keys'));
    const deployment = 'native-login-drill';
    const issuer = 'qfr-native-issuer-drill';
    const origin = 'https://127.0.0.1:1';
    const prod = {
        gateway: 'qfr-native-gateway-drill',
        issuer, deployment, origin,
        webAssetSha256: 'ab'.repeat(32),
    };
    const auth = {
        deployment, origin, issuer, mode: 'isolated', bootstrap: true,
        pins: {
            kind: 'isolated', coordinator: 'native-head',
            mapping: 'native-login', login: 'native-login',
            binding: 'native-acl', revocation: 'native-acl',
            license: 'native-license',
        },
        storageRoot: path.join(root, 'storage'),
        stateDir: path.join(root, 'state'),
        keysDir: path.join(root, 'keys'),
        replayDir: path.join(root, 'replay'),
    };
    const prodFile = path.join(root, 'native-prod.json');
    const authFile = path.join(root, 'native-authority.json');
    write0600(prodFile, JSON.stringify(prod));
    write0600(authFile, JSON.stringify(auth));
    return {
        QFEXT_NO_LISTEN: '1',
        QFEXT_DATA_DIR: path.join(root, 'data'),
        QFLIC_DIR: path.join(root, 'lic'),
        QFEXT_DIR: EXT,
        QFEXT_MC_DATA_DIR: path.join(root, 'mc'),
        QFEXT_DB_FILE: path.join(root, 'mesh-unavailable'),
        QFEXT_APPEALS_FILE: path.join(root, 'appeals.json'),
        QFEXT_ASSISTANT_TOKEN_FILE: path.join(root, 'absent-a.txt'),
        QFEXT_OWNER_TOKEN_FILE: path.join(root, 'absent-o.txt'),
        QFEXT_LEA_DIR: path.join(root, 'lea'),
        QFEXT_LEA_SIGNING_KEY_FILE: leaKey,
        QFR_NATIVE_CONFIG_FILE: prodFile,
        QFR_NATIVE_SIGNING_KEY_FILE: signKey,
        QFR_NATIVE_AUTHORITY_CONFIG_FILE: authFile,
    };
}

function evaluateLog(text) {
    const raw = String(text || '');
    const has = (ev) => raw.includes('"ev":"' + ev + '"');
    const ready = has('native-login-assembly-ready');
    const reasons = [];
    if (!ready) reasons.push('missing-native-login-assembly-ready');
    if (has('native-login-assembly-unavailable')) reasons.push('native-login-assembly-unavailable');
    if (has('lea-unavailable')) reasons.push('lea-unavailable');
    if (!has('l5-modules-loaded')) reasons.push('missing-l5-modules-loaded');
    if (has('l5-modules-load-failed')) reasons.push('l5-modules-load-failed');
    if (has('native-gateway-unavailable')) reasons.push('native-gateway-unavailable');
    return { ok: reasons.length === 0, ready, reasons };
}

function runLauncher(root, hideNames) {
    const env = Object.assign({}, process.env, prepareFixture(root));
    const serverFile = process.env.QF_DRILL_SERVER || SERVER;
    env.QFEXT_DIR = path.dirname(path.resolve(serverFile));
    for (const name of [
        'QFR_NATIVE_GATEWAY', 'QFR_NATIVE_AUTHORITY', 'QFR_NATIVE_DEPLOYMENT',
        'QFR_NATIVE_WEB_ASSET_SHA256', 'QFR_NATIVE_MARKER_SHA256',
        'QFR_NATIVE_ISSUER_PUBLIC_KEY_SPKI', 'QFR_ENTITLEMENT_SECRET',
        'QFEXT_ACCOUNT_DELETE_EXECUTE',
    ]) delete env[name];
    const args = [];
    if (hideNames && hideNames.length) {
        const preload = path.join(root, 'hide-modules.cjs');
        fs.writeFileSync(preload, [
            "'use strict';",
            'const Module = require("module");',
            'const hide = String(process.env.QF_DRILL_HIDE || "").split(",").filter(Boolean);',
            'function hidden(request) {',
            '  const base = String(request).split("/").pop();',
            '  for (const item of hide) {',
            '    if (request === item || base === item) return true;',
            '    const bare = item.replace(/\\.(?:js|cjs)$/, "");',
            '    if (base === bare) return true;',
            '  }',
            '  return false;',
            '}',
            'const orig = Module._resolveFilename;',
            'Module._resolveFilename = function (request, parent, isMain, options) {',
            '  if (hidden(request)) {',
            '    const err = new Error("Cannot find module \'" + request + "\'");',
            '    err.code = "MODULE_NOT_FOUND";',
            '    throw err;',
            '  }',
            '  return orig.call(this, request, parent, isMain, options);',
            '};',
            '',
        ].join('\n'));
        env.QF_DRILL_HIDE = hideNames.join(',');
        args.push('-r', preload);
    }
    args.push(serverFile);
    const child = spawnSync(process.execPath, args, {
        cwd: path.resolve(EXT, '../..'),
        env,
        encoding: 'utf8',
        timeout: 20000,
    });
    const text = (child.stdout || '') + '\n' + (child.stderr || '');
    return {
        status: child.status,
        signal: child.signal,
        text,
        verdict: evaluateLog(child.stdout || ''),
    };
}

module.exports = { prepareFixture, evaluateLog, runLauncher, EXT, SERVER };
