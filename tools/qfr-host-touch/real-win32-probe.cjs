'use strict';

// Harmless real-host probe: move the desktop pointer two pixels right, then
// restore it two pixels left through QfHostTouch.ps1 -> Win32 SetCursorPos.
// It proves the real PowerShell/Win32 adapter path (not just a fake performer)
// without clicking, typing or touching clipboard/keyboard state.
const { createWin32TouchPerformer } = require('../../server/product-session/touch5-win32-host.cjs');

(async () => {
    const performer = createWin32TouchPerformer({ timeoutMs: 15000 });
    const started = Date.now();
    try {
        const first = await performer.perform('move', { dx: 2, dy: 0 });
        const back = await performer.perform('move', { dx: -2, dy: 0 });
        console.log(JSON.stringify({
            host: 'Windows Win32 SetCursorPos real injection',
            first, back, roundTripMs: Date.now() - started,
            applied: !!(first && first.applied && back && back.applied),
        }));
        if (!first || !back || first.applied !== true || back.applied !== true) process.exitCode = 1;
    } finally {
        performer.close();
    }
})().catch((error) => {
    console.error(error && error.message ? error.message : String(error));
    process.exit(1);
});
