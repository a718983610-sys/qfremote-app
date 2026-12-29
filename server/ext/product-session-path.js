'use strict';

// server.js on the Tokyo host is /opt/qfremote-ext/server.js.
// require('../product-session/...') from that file looks at /opt/product-session,
// which is not the live tree. The live tree is /opt/qfremote-ext/product-session.
// The repo keeps the modules at server/product-session, next to server/ext.
// Try the same-directory product-session first, then the repo layout.
const fs = require('fs');
const path = require('path');

const NAME_RE = /^[a-z0-9][a-z0-9.-]*\.cjs$/;

function candidateDirs(fromFile) {
  const dir = path.dirname(path.resolve(fromFile));
  return [
    path.join(dir, 'product-session'),
    path.resolve(dir, '..', 'product-session'),
  ];
}

function resolveProductSessionFile(name, fromFile) {
  if (typeof name !== 'string' || (!NAME_RE.test(name) && name !== 'fast-lane-gate.js')) {
    const err = new Error('bad-product-session-name');
    err.code = 'BAD_PRODUCT_SESSION_NAME';
    throw err;
  }
  if (typeof fromFile !== 'string' || fromFile.length === 0) {
    const err = new Error('bad-from-file');
    err.code = 'BAD_PRODUCT_SESSION_FROM';
    throw err;
  }
  const tried = [];
  for (const dir of candidateDirs(fromFile)) {
    const full = path.join(dir, name);
    tried.push(full);
    try {
      if (fs.statSync(full).isFile()) return full;
    } catch (e) { /* try the next layout */ }
  }
  const err = new Error('product-session-missing');
  err.code = 'PRODUCT_SESSION_MISSING';
  err.tried = tried;
  throw err;
}

function usesExtProductSession(resolved, fromFile) {
  const root = path.resolve(path.dirname(fromFile), 'product-session');
  const file = path.resolve(resolved);
  return file === root || file.startsWith(root + path.sep);
}

function loadProductSession(name, fromFile) {
  return require(resolveProductSessionFile(name, fromFile));
}

module.exports = {
  resolveProductSessionFile,
  loadProductSession,
  usesExtProductSession,
  candidateDirs,
};
