'use strict';

// Real-host probe. Run only with a disposable visible window positioned for
// the test: it sends actual Win32 tap/down/up/double/right/wheel input through
// QfHostTouch.ps1 and signs receipts with a fresh test-only P-256 key.
const { generateKeyPairSync, sign, createHash, randomUUID } = require('node:crypto');
const { createWin32TouchHost } = require('../../server/product-session/touch5-win32-host.cjs');

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = publicKey.export({ format: 'jwk' });
const hostKey = createHash('sha256').update(Buffer.concat([
    Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url'),
])).digest('hex');
const binding = Object.freeze({ account: 'REAL-PROBE', device: 'THIS-WINDOWS-HOST', session: 'receipt-probe', revision: 'r1', hostKey });

const host = createWin32TouchHost({
    binding,
    receiptPublicKey: publicKey,
    signReceipt: (bytes) => sign('sha256', bytes, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
    isAllowed: () => true,
    timeoutMs: 10000,
});
if (!host) throw new Error('Win32 touch host could not be created');

const actions = [
    ['tap', { x: 0.25, y: 0.25 }],
    ['down', {}],
    ['up', {}],
    ['leftDown', {}],
    ['leftUp', {}],
    ['dclick', {}],
    ['doubleClick', {}],
    ['rclick', {}],
    ['rightClick', {}],
    ['wheel', { delta: -120, dx: 0 }],
];

(async () => {
    const rows = [];
    try {
        for (const [action, payload] of actions) {
            const op = { ...binding, id: randomUUID(), action, deadline: Date.now() + 3500 };
            const receipt = await host.execute(binding, op, payload, new AbortController().signal);
            const verified = !!receipt && host.verify(binding, op, receipt, receipt, payload) === true;
            rows.push({ action, status: receipt && receipt.status || null, verified,
                signatureBytes: receipt && typeof receipt.signature === 'string' ? Buffer.from(receipt.signature, 'base64url').length : 0 });
        }
        const applied = rows.every((r) => r.status === 'applied' && r.verified === true && r.signatureBytes === 64);
        console.log(JSON.stringify({ host: 'real Windows QfHostTouch/Win32 + ECDSA P-256 receipts', testOnlyKey: true, applied, rows }));
        if (!applied) process.exitCode = 1;
    } finally {
        host.close();
    }
})().catch((error) => {
    console.error(error && error.message ? error.message : String(error));
    process.exit(1);
});
