import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, walkFiles } from './_common.mjs';

/** Paths that ship inside the Windows companion injection set (also installer payload when present). */
export const COMPANION_DESTS = [
  'windows/lea/QFRLEA.exe',
  'windows/lea/qf-lea-client.exe',
  'windows/privacy-lock/app/QFLockService.exe',
  'windows/privacy-lock/app/qf-lockctl.exe',
  'windows/privacy-lock/app/QFLockUI.exe',
  'windows/privacy-lock/app/qf-lockupdater.exe',
  'windows/install-lea.ps1',
  'windows/install-system-services.ps1',
  'windows/privacy-lock/install.ps1',
  'windows/privacy-lock/install-upgrade.ps1',
  'windows/privacy-lock/uninstall.ps1',
  'windows/privacy-lock/install-manifest.template.json',
];

const WALK_IGNORE = new Set(['.git', 'node_modules', 'dist', 'build', '.dart_tool', '.gradle']);

function readList(file) {
  return fs.readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function globToRegExp(pattern) {
  let s = '';
  for (let i = 0; i < pattern.length; i++) {
    if (pattern.startsWith('**/', i)) {
      s += '(?:.*/)?';
      i += 2;
      continue;
    }
    if (pattern.startsWith('**', i)) {
      s += '.*';
      i += 1;
      continue;
    }
    const ch = pattern[i];
    if (ch === '*') s += '[^/]*';
    else if ('+?^${}()|[]\\.'.includes(ch)) s += '\\' + ch;
    else s += ch;
  }
  return new RegExp('^' + s + '$');
}

/**
 * Distribution membership used to justify mesh-gate skips.
 * A test/docs/markdown/txt file may be skipped only when this set loads
 * and the path is absent. If any manifest is missing, callers must fail closed.
 *
 * Members:
 * - every file under website/official (the website zip walks that tree)
 * - tools/qfr-cohort/server-runtime-files.txt (standalone server zip)
 * - android-app/ + tools/qfr-cohort/android-product/files.txt (APK stage)
 * - windows/package.json build.files, including globs (installer payload)
 * - the 12 Windows companion destinations
 * - Apple 3.0.1 sources that the unsigned package builds: Sources, Resources,
 *   Services/Sources, and the xcodeproj. Not Docs, not Distribution, not Services/Tests.
 */
export function loadDistributionMembers(repoRoot = REPO_ROOT) {
  const members = new Set();
  const errors = [];
  const notes = [];

  function add(rel) {
    const norm = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (norm && !norm.endsWith('/')) members.add(norm);
  }

  const website = path.join(repoRoot, 'website/official');
  if (!fs.existsSync(website)) errors.push('missing website/official');
  else {
    for (const file of walkFiles(website, { repoRoot, ignoreDirs: WALK_IGNORE })) add(file.rel);
    notes.push('website/official=all-files');
  }

  const serverList = path.join(repoRoot, 'tools/qfr-cohort/server-runtime-files.txt');
  if (!fs.existsSync(serverList)) errors.push('missing tools/qfr-cohort/server-runtime-files.txt');
  else {
    for (const line of readList(serverList)) {
      const full = path.join(repoRoot, line);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) errors.push('server-runtime missing ' + line);
      else add(line);
    }
    notes.push('server-runtime-files.txt');
  }

  const androidList = path.join(repoRoot, 'tools/qfr-cohort/android-product/files.txt');
  if (!fs.existsSync(androidList)) errors.push('missing tools/qfr-cohort/android-product/files.txt');
  else {
    for (const line of readList(androidList)) {
      const rel = line.startsWith('android-app/') ? line : 'android-app/' + line;
      const full = path.join(repoRoot, rel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) errors.push('android-product missing ' + rel);
      else add(rel);
    }
    notes.push('android-product/files.txt');
  }

  const pkgPath = path.join(repoRoot, 'windows/package.json');
  if (!fs.existsSync(pkgPath)) errors.push('missing windows/package.json');
  else {
    let pkg = null;
    try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); }
    catch (e) { errors.push('windows/package.json unreadable'); }
    const patterns = pkg && pkg.build && Array.isArray(pkg.build.files) ? pkg.build.files : null;
    if (!patterns) errors.push('windows/package.json build.files missing');
    else {
      const windowsRoot = path.join(repoRoot, 'windows');
      const all = walkFiles(windowsRoot, { repoRoot, ignoreDirs: WALK_IGNORE });
      for (const pat of patterns) {
        const pattern = String(pat).replace(/\\/g, '/');
        if (pattern.includes('*')) {
          const re = globToRegExp(pattern);
          let n = 0;
          for (const file of all) {
            const relToWin = file.rel.startsWith('windows/') ? file.rel.slice('windows/'.length) : file.rel;
            if (re.test(relToWin)) {
              add(file.rel);
              n++;
            }
          }
          if (n === 0) errors.push('windows build.files glob matched 0: ' + pattern);
        } else {
          const rel = 'windows/' + pattern.replace(/^\/+/, '');
          const full = path.join(repoRoot, rel);
          if (!fs.existsSync(full) || !fs.statSync(full).isFile()) errors.push('windows build.files missing ' + rel);
          else add(rel);
        }
      }
      notes.push('windows/package.json build.files');
    }
  }

  for (const dest of COMPANION_DESTS) {
    const full = path.join(repoRoot, dest);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) errors.push('companion missing ' + dest);
    else add(dest);
  }
  notes.push('windows-companions=12');

  const appleDirs = [
    'AppleApp/Sources',
    'AppleApp/Resources',
    'AppleApp/Services/Sources',
    'AppleApp/QFRemoteApple.xcodeproj',
  ];
  for (const dir of appleDirs) {
    const full = path.join(repoRoot, dir);
    if (!fs.existsSync(full)) errors.push('missing ' + dir);
    else {
      let n = 0;
      for (const file of walkFiles(full, { repoRoot, ignoreDirs: WALK_IGNORE })) {
        add(file.rel);
        n++;
      }
      if (n === 0) errors.push('apple member dir empty ' + dir);
      notes.push(dir + '=' + n);
    }
  }

  return { ok: errors.length === 0, members, errors, notes };
}
