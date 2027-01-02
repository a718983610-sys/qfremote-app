'use strict';
// Gate-8: assistbridge distribution package identity.
//
// Defines the distribution package component list and computes a
// recomputable package digest over the components that live in this
// repository. External QFCore binaries (controller/account/server/agent)
// are NOT in this repo; they are registered as placeholders whose
// version + SHA-256 must be pinned by the kernel line before the
// package identity can be called complete. This script never invents
// a digest for a component it cannot read.
//
// Digest algorithm (packageDigest):
//   SHA-256 over the UTF-8 concatenation, for every in-repo component
//   sorted by path ascending, of:  "<path>\0<sha256-hex>\0<size>\n"
// Per-file sha256 is over the raw file bytes. Anyone with the same
// tree can recompute:  node server/assistbridge/tools/package-identity.cjs
// Optional tarball: --tar <out.tar.gz> writes a deterministic tarball
// (sorted names, uid/gid 0, mtime 0, gzip -n) of the in-repo
// components and prints its SHA-256.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..');

function listJs(dir) {
    return fs.readdirSync(path.join(REPO, dir))
        .filter((f) => f.endsWith('.js'))
        .sort()
        .map((f) => dir + '/' + f);
}

// In-repo distribution components (source + config template).
const IN_REPO = [
    ...listJs('server/assistbridge/src'),
    ...listJs('server/assistbridge/host'),
    ...listJs('server/assistbridge/poller'),
    'server/assistbridge/config.example.json',
].sort();

// External components: supplied by the QFCore kernel line, not present
// in this repository. Identity fields must be pinned at packaging time.
const EXTERNAL = ['qfcore-controller', 'qfcore-account', 'qfcore-server', 'qfcore-agent']
    .map((name) => ({
        name,
        kind: 'external-binary',
        status: 'NOT_IN_REPO',
        version: null,   // to be pinned by kernel line (binary --version output)
        sha256: null,    // to be pinned at packaging from the actual binary
        source: 'QFCore kernel line build artifact',
    }));

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function buildManifest() {
    const components = IN_REPO.map((p) => {
        const buf = fs.readFileSync(path.join(REPO, p));
        return { path: p, size: buf.length, sha256: sha256(buf) };
    });
    const canonical = components
        .map((c) => c.path + '\0' + c.sha256 + '\0' + c.size + '\n')
        .join('');
    return {
        package: 'qfremote-assistbridge',
        identityVersion: 1,
        generatedBy: 'server/assistbridge/tools/package-identity.cjs',
        digestAlgorithm:
            'SHA-256 over sorted "<path>\\0<sha256-hex>\\0<size>\\n" lines of in-repo components',
        packageDigest: sha256(Buffer.from(canonical, 'utf8')),
        componentCount: components.length,
        totalBytes: components.reduce((a, c) => a + c.size, 0),
        components,
        externalComponents: EXTERNAL,
        identityComplete: false,
        identityIncompleteReason:
            'external QFCore binaries are not in this repo; version+sha256 ' +
            'must be pinned by the kernel line before this identity is complete',
    };
}

if (require.main === module) {
    const manifest = buildManifest();
    const tarIdx = process.argv.indexOf('--tar');
    if (tarIdx >= 0 && process.argv[tarIdx + 1]) {
        const out = process.argv[tarIdx + 1];
        execFileSync('tar', [
            '--sort=name', '--owner=0', '--group=0', '--numeric-owner',
            '--mtime=@0', '-czf', out, ...IN_REPO,
        ], { cwd: REPO, env: { ...process.env, GZIP: '-n' } });
        manifest.tarball = {
            file: path.basename(out),
            sha256: sha256(fs.readFileSync(out)),
            note: 'deterministic tar of in-repo components only; external binaries not included',
        };
    }
    process.stdout.write(JSON.stringify(manifest, null, 2) + '\n');
}

module.exports = { buildManifest, IN_REPO, EXTERNAL };
