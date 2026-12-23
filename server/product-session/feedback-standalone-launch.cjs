'use strict';

// Trusted launcher for the feedback route. The default CLI in standalone.cjs
// does not call this and does not read a credential. This process listens
// on loopback only. The command line never supplies confirmInbox, so it
// cannot answer 200 DELIVERED.

const path = require('node:path');
const { createStandalone } = require('./standalone.cjs');

function loopbackPeer(socket) {
    const peer = socket && socket.remoteAddress;
    return peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
}

function refuse(code) {
    const err = new Error(code);
    err.code = code;
    return err;
}

function startFeedbackStandalone({ credentialFile, host = '127.0.0.1', confirmInbox = null, tls = null } = {}) {
    if (host !== '127.0.0.1' && host !== '::1') throw refuse('FEEDBACK_LISTEN_REFUSED');
    if (typeof credentialFile !== 'string' || !path.isAbsolute(credentialFile)) throw refuse('FEEDBACK_CREDENTIAL_REFUSED');
    if (confirmInbox !== null && typeof confirmInbox !== 'function') throw refuse('FEEDBACK_CREDENTIAL_REFUSED');
    const server = createStandalone({
        ...(tls ? { tls } : {}),
        feedbackCredential: {
            file: credentialFile,
            ...(tls ? {} : { verifyPeer: loopbackPeer }),
            confirmInbox,
        },
    });
    return { server, host, deliveredByDefault: false };
}

function parseArgs(argv) {
    const out = { host: '127.0.0.1', port: 8449 };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--credential') out.credentialFile = argv[++i];
        else if (a === '--port') out.port = Number(argv[++i]);
        else if (a === '--host') out.host = argv[++i];
        else return null;
    }
    return out;
}

if (require.main === module) {
    const args = parseArgs(process.argv.slice(2));
    if (!args || typeof args.credentialFile !== 'string' || !Number.isInteger(args.port) || args.port < 0 || args.port > 65535) {
        console.error('FEEDBACK_LAUNCH_REFUSED');
        process.exitCode = 2;
    } else {
        try {
            const started = startFeedbackStandalone({
                credentialFile: args.credentialFile,
                host: args.host,
                confirmInbox: null,
            });
            started.server.once('error', (error) => {
                console.error('QFPRODUCT_START_FAILED', error.code || 'UNKNOWN');
                process.exitCode = 1;
            });
            started.server.listen(args.port, started.host, () => {
                console.log('QFPRODUCT_FEEDBACK_LISTEN ' + started.host + ':' + started.server.address().port + ' delivered=false');
            });
            const stop = () => {
                const timer = setTimeout(() => started.server.closeAllConnections(), 1500);
                timer.unref();
                started.server.close();
            };
            process.once('SIGINT', stop);
            process.once('SIGTERM', stop);
        } catch (e) {
            console.error(e.code || 'FEEDBACK_LAUNCH_REFUSED');
            process.exitCode = 2;
        }
    }
}

module.exports = { startFeedbackStandalone, loopbackPeer };
