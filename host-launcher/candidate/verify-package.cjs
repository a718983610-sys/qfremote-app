'use strict';
// Verify an installed/staged host package against its
// install-manifest.json: every listed file present with matching
// sha256, no unlisted files, and a production manifest must not
// carry a test-hooks agent exe. Exit 0 = package intact.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TEST_HOOKS = ['QFR_HOST_AUTO_DECISION', 'QFR_HOST_AUTO_BATCH',
  'QFR_HOST_AUTO_EDITABLE', 'QFR_HOST_KEY_PLAINTEXT_TEST'];

function listFiles(dir, prefix = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? prefix + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...listFiles(path.join(dir, e.name),
      rel));
    else out.push(rel);
  }
  return out;
}

function verifyPackage(dir) {
  const problems = [];
  const manifestFile = path.join(dir, 'install-manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch {
    return { ok: false, problems: ['install-manifest.json unreadable'] };
  }
  if (manifest.schema !== 'qfr.host-package/1') {
    problems.push('unknown manifest schema ' + manifest.schema);
  }
  const listed = new Map();
  for (const f of manifest.files || []) {
    listed.set(f.name, f);
    const file = path.join(dir, f.name);
    if (!fs.existsSync(file)) {
      problems.push('missing ' + f.name);
      continue;
    }
    const buf = fs.readFileSync(file);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== f.sha256) problems.push('sha256 mismatch ' + f.name);
    if (buf.length !== f.bytes) problems.push('size mismatch ' + f.name);
  }
  for (const rel of listFiles(dir)) {
    if (rel !== 'install-manifest.json' && !listed.has(rel)) {
      problems.push('unlisted file ' + rel);
    }
  }
  const exe = path.join(dir, 'qfr-host-agent.exe');
  if (fs.existsSync(exe)) {
    const buf = fs.readFileSync(exe);
    const hooks = TEST_HOOKS.filter(h => buf.includes(Buffer.from(h)));
    if (hooks.length && manifest.agentBuild !== 'test-hooks') {
      problems.push('production package carries test-hooks exe: ' +
        hooks.join(', '));
    }
    if (!hooks.length && manifest.agentBuild === 'test-hooks') {
      problems.push('manifest claims test-hooks but exe has none');
    }
  }
  return { ok: problems.length === 0, problems,
    agentBuild: manifest.agentBuild,
    files: (manifest.files || []).length };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  let dir = '.';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') dir = argv[++i];
    else { console.error('unknown arg ' + argv[i]); process.exit(2); }
  }
  const r = verifyPackage(dir);
  if (r.ok) {
    console.log('package OK: ' + r.files + ' files, agentBuild=' +
      r.agentBuild);
  } else {
    for (const p of r.problems) console.error('FAIL ' + p);
    process.exitCode = 1;
  }
}

module.exports = { verifyPackage, TEST_HOOKS };
