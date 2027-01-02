import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMeshCentralGate, runMeshCentralGateFromCli, PINNED_LEDGER_PATHS, IPA_LEGACY_CHECKER, TEST_PIN_OVERRIDE } from './gate-meshcentral.mjs';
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

  // 7) Equal-count ledger path swap is an identity change
  {
    const r = makeMiniRepo('ledger-identity');
    const entries = [];
    const swapCount = Math.max(1, PINNED_LEDGER_PATHS.length);
    for (let i = 0; i < swapCount; i++) {
      const rel = `src/swap${i}.js`;
      const buf = Buffer.from('meshcentral\n', 'utf8');
      fs.writeFileSync(path.join(r, rel), buf);
      entries.push({ path: rel, sha256: sha256(buf), markers: ['meshcentral'], reason: 'swap' });
    }
    const lp = path.join(r, 'known-residue-ledger.json');
    fs.writeFileSync(lp, JSON.stringify({ categories: { web_hashed_comments: { entries } } }));
    const res = runMeshCentralGate({
      repoRoot: r,
      ledgerPath: lp,
      targets: [{ group: 'src', dir: 'src' }],
      distributionProof: { ok: true, members: new Set() },
    });
    check(
      'neg-7: deleting one ledger path and adding another (equal count) is ledger_identity_changed',
      !res.ok && res.ledgerErrors.some((e) => e.reason.includes('ledger_identity_changed')) && entries.length === swapCount,
      res.ledgerErrors.map((e) => e.reason).join('; ')
    );
  }

  // 8) test/docs files ship only when membership says so
  {
    const r = makeMiniRepo('dist-member');
    fs.mkdirSync(path.join(r, 'src/test'), { recursive: true });
    fs.mkdirSync(path.join(r, 'src/docs'), { recursive: true });
    fs.writeFileSync(path.join(r, 'src/test/hidden.js'), 'meshcentral\n');
    fs.writeFileSync(path.join(r, 'src/docs/note.md'), 'meshcentral\n');
    fs.writeFileSync(path.join(r, 'src/clean.js'), 'console.log(1);\n');
    const lp = path.join(r, 'ledger.json');
    fs.writeFileSync(lp, JSON.stringify({ categories: { web_hashed_comments: { entries: [] } } }));
    const shipped = runMeshCentralGate({
      repoRoot: r,
      ledgerPath: lp,
      targets: [{ group: 'src', dir: 'src' }],
      distributionProof: { ok: true, members: new Set(['src/test/hidden.js']) },
    });
    check(
      'neg-8a: a test file that is a distribution member is scanned',
      !shipped.ok && shipped.unexpectedHits.some((h) => h.rel === 'src/test/hidden.js'),
      JSON.stringify(shipped.unexpectedHits)
    );
    check(
      'neg-8b: a docs markdown file that is not a member stays skipped',
      !shipped.unexpectedHits.some((h) => h.rel === 'src/docs/note.md'),
      JSON.stringify(shipped.unexpectedHits)
    );
    const unshipped = runMeshCentralGate({
      repoRoot: r,
      ledgerPath: lp,
      targets: [{ group: 'src', dir: 'src' }],
      distributionProof: { ok: true, members: new Set() },
      skipLedgerPin: true,
      testPinOverride: TEST_PIN_OVERRIDE,
    });
    check(
      'pos-gates: non-member test and docs files are not scanned',
      unshipped.ok && unshipped.unexpectedHits.length === 0,
      JSON.stringify(unshipped.unexpectedHits)
    );
  }

  // 9) IPA checker exemption requires the registered reason and dies if the file ships
  {
    const r = makeMiniRepo('ipa-exempt');
    const rel = IPA_LEGACY_CHECKER.path;
    fs.mkdirSync(path.join(r, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(r, rel), 'markers = ("meshcentral", "control.ashx")\nraise ValueError("legacy")\n');
    fs.writeFileSync(path.join(r, 'src/clean.js'), 'console.log(1);\n');
    const lp = path.join(r, 'ledger.json');
    fs.writeFileSync(lp, JSON.stringify({ categories: { web_hashed_comments: { entries: [] } } }));
    const exempt = runMeshCentralGate({
      repoRoot: r,
      ledgerPath: lp,
      targets: [{ group: 'src', dir: 'src' }, { group: 'apple', dir: 'AppleApp' }],
      distributionProof: { ok: true, members: new Set() },
      skipLedgerPin: true,
      testPinOverride: TEST_PIN_OVERRIDE,
    });
    check(
      'pos-ipa: check_ipa_legacy_account.py exemption is registered when it does not ship',
      exempt.ok && exempt.exemptions.some((e) => e.rel === rel && e.reason.includes('不是 IPA 成员')),
      JSON.stringify(exempt.exemptions)
    );
    const shipped = runMeshCentralGate({
      repoRoot: r,
      ledgerPath: lp,
      targets: [{ group: 'src', dir: 'src' }, { group: 'apple', dir: 'AppleApp' }],
      distributionProof: { ok: true, members: new Set([rel]) },
    });
    check(
      'neg-9: IPA checker exemption does not apply once the file is a distribution member',
      !shipped.ok && shipped.unexpectedHits.some((h) => h.rel === rel),
      JSON.stringify(shipped.unexpectedHits)
    );
  }

  // 10) UTF-16BE and extensionless files cannot hide a marker
  {
    const r = makeMiniRepo('utf16be');
    const lp = path.join(r, 'ledger.json');
    fs.writeFileSync(lp, JSON.stringify({ categories: { web_hashed_comments: { entries: [] } } }));
    function toBe(s) {
      const le = Buffer.from(s, 'utf16le');
      const be = Buffer.alloc(le.length);
      for (let i = 0; i < le.length; i += 2) {
        be[i] = le[i + 1];
        be[i + 1] = le[i];
      }
      return be;
    }
    fs.writeFileSync(path.join(r, 'src/be.ps1'), Buffer.concat([Buffer.from([0xfe, 0xff]), toBe('meshcentral\n')]));
    fs.writeFileSync(path.join(r, 'src/noext'), toBe('mesh agent\nxxxx'));
    const res = runMeshCentralGate({
      repoRoot: r,
      ledgerPath: lp,
      targets: [{ group: 'src', dir: 'src' }],
      distributionProof: { ok: true, members: new Set() },
    });
    check(
      'neg-10a: UTF-16BE BOM payload rejected',
      !res.ok && res.unexpectedHits.some((h) => h.rel === 'src/be.ps1' && h.markers.includes('meshcentral')),
      JSON.stringify(res.unexpectedHits)
    );
    check(
      'neg-10b: extensionless UTF-16BE payload rejected',
      !res.ok && res.unexpectedHits.some((h) => h.rel === 'src/noext' && h.markers.includes('mesh agent')),
      JSON.stringify(res.unexpectedHits)
    );
  }

  // 11) plist fake link, and pbxproj is no longer a secrets binary exclusion
  {
    const r = makeMiniRepo('plist-pbx');
    fs.writeFileSync(path.join(r, 'src/Info.plist'), '<string>https://example.com/app</string>\n');
    const ph = runPlaceholdersGate({ repoRoot: r, targets: ['src'] });
    check(
      'neg-11: plist fake URL rejected',
      !ph.ok && ph.hits.some((h) => h.rule === 'fake-url-example-or-placeholder'),
      ph.hits.map((h) => h.rule).join(',')
    );
    const mail = ['dev', 'real-company.com'].join('@');
    const mail2 = ['ops', 'real-company.com'].join('@');
    fs.writeFileSync(path.join(r, 'src/project.pbxproj'), 'owner = "' + mail + '";\n');
    fs.writeFileSync(path.join(r, 'src/Main.storyboard'), '<string>' + mail2 + '</string>\n');
    const sec = runSecretsGate({ repoRoot: r, targets: ['src'] });
    check(
      'neg-12: pbxproj and storyboard emails are scanned, not skipped as binary',
      !sec.ok && sec.violations.some((v) => v.rel.endsWith('.pbxproj')) && sec.violations.some((v) => v.rel.endsWith('.storyboard')),
      sec.violations.map((v) => v.rel).join(',')
    );
  }

  // 12) Renaming the ledger file cannot skip the identity pin
  {
    const r = makeMiniRepo('ledger-rename');
    const entries = [];
    const swapCount = Math.max(1, PINNED_LEDGER_PATHS.length);
    for (let i = 0; i < swapCount; i++) {
      const rel = `src/renamed${i}.js`;
      const buf = Buffer.from('console.log(1);\n', 'utf8');
      fs.writeFileSync(path.join(r, rel), buf);
      entries.push({ path: rel, sha256: sha256(buf), markers: [], reason: 'renamed' });
    }
    const lp = path.join(r, 'not-the-known-ledger.json');
    fs.writeFileSync(lp, JSON.stringify({ categories: { web_hashed_comments: { entries } } }));
    const res = runMeshCentralGate({
      repoRoot: r,
      ledgerPath: lp,
      targets: [{ group: 'src', dir: 'src' }],
      distributionProof: { ok: true, members: new Set() },
    });
    check(
      'neg-13: a renamed ledger with eight different paths is still ledger_identity_changed',
      !res.ok && res.ledgerErrors.some((e) => e.reason.includes('ledger_identity_changed')) && path.basename(lp) !== 'known-residue-ledger.json',
      res.ledgerErrors.map((e) => e.reason).join('; ')
    );
  }

  // 13) New placeholder extensions cannot hide a fake domain
  {
    const r = makeMiniRepo('new-ext');
    fs.writeFileSync(path.join(r, 'src/Evil.kt'), 'val host = "example.com"\n');
    fs.writeFileSync(path.join(r, 'src/App.entitlements'), '<string>example.com</string>\n');
    fs.writeFileSync(path.join(r, 'src/app.gradle'), 'url "https://example.com/repo"\n');
    const ph = runPlaceholdersGate({ repoRoot: r, targets: ['src'] });
    const hitExt = new Set(ph.hits.map((h) => path.extname(h.rel)));
    check(
      'neg-14: kt, entitlements, and gradle fake domains are scanned',
      !ph.ok && hitExt.has('.kt') && hitExt.has('.entitlements') && hitExt.has('.gradle'),
      ph.hits.map((h) => h.rel).join(',')
    );
  }

  // 14) Production callers cannot skip or replace the ledger pin
  {
    const r = makeMiniRepo('pin-production');
    fs.writeFileSync(path.join(r, 'src/clean.js'), 'console.log(1);\n');
    const lp = path.join(r, 'ledger.json');
    // Pin is empty after 2027-01-02 ledger clear-out; one unpinned entry must still trip identity check.
    fs.writeFileSync(lp, JSON.stringify({ categories: { web_hashed_comments: { entries: [{ path: 'src/clean.js', sha256: sha256(Buffer.from('console.log(1);\n')), markers: [], reason: 'pin-spoof' }] } } }));
    const spoofed = runMeshCentralGate({
      repoRoot: r,
      ledgerPath: lp,
      targets: [{ group: 'src', dir: 'src' }],
      distributionProof: { ok: true, members: new Set() },
      skipLedgerPin: true,
      pinnedPaths: ['src/clean.js'],
    });
    check(
      'neg-15: skipLedgerPin and pinnedPaths are ignored without the test token',
      !spoofed.ok && spoofed.pinSource === 'production-pinned' && spoofed.ledgerErrors.some((e) => e.reason.includes('ledger_identity_changed')),
      spoofed.pinSource + ' ' + spoofed.ledgerErrors.map((e) => e.reason).join('; ')
    );
    const cli = runMeshCentralGateFromCli(['node', 'gate-meshcentral.mjs', '--skip-ledger-pin', '--pinned-paths=src/clean.js']);
    check(
      'neg-16: CLI pin flags are ignored and the production pin stays on',
      cli.ignoredCliPinFlags === true && cli.pinSource === 'production-pinned',
      JSON.stringify({ ignored: cli.ignoredCliPinFlags, pinSource: cli.pinSource, ok: cli.ok })
    );
  }

  console.log(`test-gates-negative PASS ${passed}/${passed}`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
