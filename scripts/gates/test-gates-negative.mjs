import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMeshCentralGate } from './gate-meshcentral.mjs';
import { runPlaceholdersGate } from './gate-placeholders-links.mjs';
import { runSecretsGate } from './gate-secrets-email.mjs';

let passed = 0;
function check(name, cond, detail = '') {
  assert.ok(cond, `[FAIL] ${name}: ${detail}`);
  passed++;
  console.log(`[PASS] ${name}${detail ? ' (' + detail + ')' : ''}`);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-gates-neg-'));
try {
  // Helper to create a clean mini repo
  function makeMiniRepo(name) {
    const dir = path.join(tmpRoot, name);
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    return dir;
  }

  // 1) Ledger entry count > 8 -> FAIL
  {
    const r = makeMiniRepo('ledger-over-limit');
    const entries = [];
    for (let i = 0; i < 9; i++) {
      const rel = `src/f${i}.js`;
      const buf = Buffer.from('meshcentral\n', 'utf8');
      fs.writeFileSync(path.join(r, rel), buf);
      entries.push({ path: rel, sha256: sha256(buf), markers: ['meshcentral'], reason: 'test' });
    }
    const lp = path.join(r, 'ledger.json');
    fs.writeFileSync(lp, JSON.stringify({ categories: { web_hashed_comments: { entries } } }));
    const res = runMeshCentralGate({ repoRoot: r, ledgerPath: lp, targets: [{ group: 'src', dir: 'src' }] });
    check(
      'neg-1: ledger entries > 8 rejected',
      !res.ok && res.ledgerErrors.some((e) => e.reason.includes('ledger_entry_limit_exceeded')),
      res.ledgerErrors.map((e) => e.reason).join('; ')
    );
  }

  // 2) Unknown ledger category -> FAIL
  {
    const r = makeMiniRepo('ledger-bad-cat');
    const buf = Buffer.from('meshcentral\n', 'utf8');
    fs.writeFileSync(path.join(r, 'src/a.js'), buf);
    const lp = path.join(r, 'ledger.json');
    fs.writeFileSync(lp, JSON.stringify({
      categories: {
        fabricated_category: { entries: [{ path: 'src/a.js', sha256: sha256(buf), markers: ['meshcentral'] }] },
      },
    }));
    const res = runMeshCentralGate({ repoRoot: r, ledgerPath: lp, targets: [{ group: 'src', dir: 'src' }] });
    check(
      'neg-2: unknown ledger category rejected',
      !res.ok && res.ledgerErrors.some((e) => e.reason.includes('unknown_ledger_category')),
      res.ledgerErrors.map((e) => e.reason).join('; ')
    );
  }

  // 3) Spoofed visited: true & spoofed category in ledger entry -> CANNOT bypass
  {
    const r = makeMiniRepo('ledger-spoof-visited');
    const outsideBuf = Buffer.from('meshcentral\n', 'utf8');
    fs.mkdirSync(path.join(r, 'outside'), { recursive: true });
    fs.writeFileSync(path.join(r, 'outside/hidden.js'), outsideBuf);
    fs.writeFileSync(path.join(r, 'src/clean.js'), 'console.log(1);\n');
    const lp = path.join(r, 'ledger.json');
    fs.writeFileSync(lp, JSON.stringify({
      categories: {
        web_hashed_comments: {
          entries: [{
            path: 'outside/hidden.js',
            sha256: sha256(outsideBuf),
            markers: ['meshcentral'],
            visited: true,
            category: 'fake_cat',
          }],
        },
      },
    }));
    const res = runMeshCentralGate({ repoRoot: r, ledgerPath: lp, targets: [{ group: 'src', dir: 'src' }] });
    check(
      'neg-3: spoofed visited:true/category cannot bypass unvisited check',
      !res.ok && res.ledgerErrors.some((e) => e.reason.includes('stale_unvisited_entry')),
      res.ledgerErrors.map((e) => e.reason).join('; ')
    );
  }

  // 4) Placeholder links: bare example.com, //example.com, JS concat, join, template literal -> ALL FAIL
  {
    const r = makeMiniRepo('placeholders');
    const cases = [
      ['bare.html', '<p>Visit example.com for downloads</p>', 'bare-example-domain'],
      ['proto.html', '<a href="//example.com/app.dmg">Download</a>', 'protocol-relative-fake-url'],
      ['concat.js', "const u = 'https://' + 'example' + '.com' + '/dl';", 'js-concat-fake-domain'],
      ['join.js', "const h = ['example', 'com'].join('.');", 'js-join-fake-domain'],
      ['tmpl.js', "const t = `https://example${'.'}com/app`;", 'js-template-fake-domain'],
    ];
    for (const [fname, content, expectedRule] of cases) {
      const sub = path.join(r, fname.replace('.', '_'));
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, fname), content, 'utf8');
      const res = runPlaceholdersGate({ repoRoot: r, targets: [path.basename(sub)] });
      check(
        `neg-4 (${fname}): ${expectedRule} rejected`,
        !res.ok && res.hits.some((h) => h.rule === expectedRule),
        res.hits.map((h) => h.rule).join(',')
      );
    }
  }

  // 5) UTF-16LE (BOM & BOM-less) in .ps1 and .js hiding meshcentral -> ALL FAIL
  {
    const r = makeMiniRepo('utf16-mesh');
    const lp = path.join(r, 'ledger.json');
    fs.writeFileSync(lp, JSON.stringify({ categories: { web_hashed_comments: { entries: [] } } }));

    const ps1Bom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Write-Host "MeshCentral"\n', 'utf16le')]);
    const jsNoBom = Buffer.from('const x = "mesh agent";\n', 'utf16le');
    fs.writeFileSync(path.join(r, 'src/sneaky.ps1'), ps1Bom);
    fs.writeFileSync(path.join(r, 'src/sneaky.js'), jsNoBom);

    const res = runMeshCentralGate({ repoRoot: r, ledgerPath: lp, targets: [{ group: 'src', dir: 'src' }] });
    check(
      'neg-5a: UTF-16LE BOM .ps1 hiding meshcentral rejected',
      !res.ok && res.unexpectedHits.some((h) => h.rel === 'src/sneaky.ps1' && h.markers.includes('meshcentral')),
      JSON.stringify(res.unexpectedHits.find((h) => h.rel === 'src/sneaky.ps1'))
    );
    check(
      'neg-5b: UTF-16LE BOM-less .js hiding mesh agent rejected',
      !res.ok && res.unexpectedHits.some((h) => h.rel === 'src/sneaky.js' && h.markers.includes('mesh agent')),
      JSON.stringify(res.unexpectedHits.find((h) => h.rel === 'src/sneaky.js'))
    );
  }

  // 6) gate-secrets-email scanned === 0 (empty dir or binary-only dir) -> FAIL
  {
    const r = makeMiniRepo('secrets-zero');
    fs.mkdirSync(path.join(r, 'empty_dir'), { recursive: true });
    fs.mkdirSync(path.join(r, 'bin_only'), { recursive: true });
    fs.writeFileSync(path.join(r, 'bin_only/logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const resEmpty = runSecretsGate({ repoRoot: r, targets: ['empty_dir'] });
    check(
      'neg-6a: gate-secrets-email fails on 0-file directory',
      !resEmpty.ok && resEmpty.scope.scannedFiles === 0 && resEmpty.errors.includes('total_scanned_zero'),
      resEmpty.errors.join('; ')
    );

    const resBin = runSecretsGate({ repoRoot: r, targets: ['bin_only'] });
    check(
      'neg-6b: gate-secrets-email fails on binary-only (0 scannable) directory',
      !resBin.ok && resBin.scope.scannedFiles === 0 && resBin.errors.some((e) => e.includes('zero_scannable_files')),
      resBin.errors.join('; ')
    );
  }

  console.log(`test-gates-negative PASS ${passed}/${passed}`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
