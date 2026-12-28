'use strict';

// Companion process entry loaded with the Windows package. It does not
// start a legacy repair and does not block the UI thread on pipe IO.

const { createCompanionBridge } = require('./qfr-pipe-bridge');

function loadWithPackage(pkg) {
  const files = pkg && pkg.build && Array.isArray(pkg.build.files) ? pkg.build.files : [];
  if (!files.includes('qfr-companion.js') || !files.includes('qfr-pipe-bridge.js')) {
    return { ok: false, code: 'NOT_IN_PACKAGE' };
  }
  const bridge = createCompanionBridge();
  return { ok: true, bridge, blocked: false };
}

module.exports = { loadWithPackage };
