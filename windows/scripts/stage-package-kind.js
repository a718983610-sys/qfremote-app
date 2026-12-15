'use strict';
/*
 * 同一套脚本分别铺普通包和隔离包的实际文件，并核对包内身份。
 * 不签名、不调用 NSIS、不访问正式站、不改仓内 base-urls.js。
 *
 *   node windows/scripts/stage-package-kind.js --kind production|isolation|both
 *       [--windows-dir <dir>] [--out-dir <dir>] [--asar-cli <path>]
 *
 * 普通包：build-flavor=production，PACKAGE_KIND=production，
 *         build.files 不含 isolation-base.json。
 * 隔离包：只改 staging 副本的 PACKAGE_KIND 为 isolation。
 *         不写入获准配置；缺配置必须停止，且 fallbackToProduction=false。
 * 有 @electron/asar CLI 才写未签 ASAR；没有就只留目录和清单。
 * makensis / 7z / electron-builder 缺失时记入 missingTools，不当成安装器成功。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

function die(msg) { console.error('stage-package-kind: FAIL ' + msg); process.exit(1); }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function sha256File(p) { return sha256(fs.readFileSync(p)); }

function parseArgs(argv) {
  const o = { kind: 'both' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--kind') o.kind = argv[++i];
    else if (argv[i] === '--windows-dir') o.windowsDir = argv[++i];
    else if (argv[i] === '--out-dir') o.outDir = argv[++i];
    else if (argv[i] === '--asar-cli') o.asarCli = argv[++i];
  }
  return o;
}

function expandFiles(windowsDir, patterns) {
  const out = [];
  for (const f of patterns) {
    if (!f.includes('*')) { out.push(f); continue; }
    const hits = fs.globSync(f, { cwd: windowsDir })
      .filter((h) => fs.statSync(path.join(windowsDir, h)).isFile())
      .sort();
    if (!hits.length) die('glob 无匹配：' + f);
    out.push(...hits);
  }
  return out;
}

function copyStaged(windowsDir, files, srcDir) {
  fs.rmSync(srcDir, { recursive: true, force: true });
  const missing = [];
  const rows = [];
  for (const f of files) {
    const s = path.join(windowsDir, f);
    if (!fs.existsSync(s) || !fs.statSync(s).isFile()) { missing.push(f); continue; }
    const d = path.join(srcDir, f);
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(s, d);
    rows.push({ path: f, bytes: fs.statSync(d).size, sha256: sha256File(d) });
  }
  if (missing.length) die('staging 缺文件：' + JSON.stringify(missing));
  return rows;
}

function rewriteIsolationKind(basePath) {
  const src = fs.readFileSync(basePath, 'utf8');
  const from = "const PACKAGE_KIND = 'production';";
  const to = "const PACKAGE_KIND = 'isolation';";
  if (!src.includes(from)) die('隔离 staging 的源 base-urls.js 不是 production 常量，拒绝改写');
  if (src.includes(to)) die('仓内 base-urls.js 已含 isolation 常量，普通包会被污染');
  const next = src.replace(from, to);
  if (next === src || !next.includes(to) || next.includes(from)) die('隔离身份改写失败');
  fs.writeFileSync(basePath, next);
}

function loadFresh(modPath) {
  delete require.cache[require.resolve(modPath)];
  return require(modPath);
}

function missingTools() {
  const missing = [];
  for (const name of ['makensis', '7z', 'electron', 'electron-builder']) {
    const r = spawnSync('sh', ['-c', 'command -v ' + name], { encoding: 'utf8' });
    if (r.status !== 0) missing.push(name);
  }
  return missing;
}

function findAsarCli(explicit) {
  if (explicit) return fs.existsSync(explicit) ? explicit : '';
  const candidates = [
    '/tmp/packtools/node_modules/@electron/asar/bin/asar.mjs',
    '/tmp/packtools/node_modules/@electron/asar/bin/asar.js'
  ];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

function tryAsar(asarCli, srcDir, asarOut) {
  if (!asarCli) return { packed: false, reason: 'asar-cli-absent' };
  const pack = spawnSync(process.execPath, [asarCli, 'pack', srcDir, asarOut], { encoding: 'utf8' });
  if (pack.status !== 0 || !fs.existsSync(asarOut)) {
    return { packed: false, reason: 'asar-pack-failed', status: pack.status, stderr: pack.stderr || '' };
  }
  const list = spawnSync(process.execPath, [asarCli, 'list', asarOut], { encoding: 'utf8' });
  if (list.status !== 0) return { packed: false, reason: 'asar-list-failed', stderr: list.stderr || '' };
  return {
    packed: true,
    path: asarOut,
    bytes: fs.statSync(asarOut).size,
    sha256: sha256File(asarOut),
    listedPaths: list.stdout.split(/\r?\n/).map((s) => s.trim().replace(/^\//, '')).filter(Boolean)
  };
}

function stageOne(opts) {
  const kind = opts.kind;
  const windowsDir = opts.windowsDir;
  const srcDir = path.join(opts.outDir, kind, 'staged');
  const pkg = JSON.parse(fs.readFileSync(path.join(windowsDir, 'package.json'), 'utf8'));
  const files = expandFiles(windowsDir, pkg.build.files || []);
  if (files.includes('isolation-base.json')) die(kind + ' 的 build.files 含 isolation-base.json');
  const rows = copyStaged(windowsDir, files, srcDir);
  if (kind === 'isolation') rewriteIsolationKind(path.join(srcDir, 'base-urls.js'));
  const baseRow = rows.find((r) => r.path === 'base-urls.js');
  if (baseRow) {
    baseRow.bytes = fs.statSync(path.join(srcDir, 'base-urls.js')).size;
    baseRow.sha256 = sha256File(path.join(srcDir, 'base-urls.js'));
  }
  const flavor = loadFresh(path.join(srcDir, 'build-flavor.js'));
  const baseUrls = loadFresh(path.join(srcDir, 'base-urls.js'));
  const boot = baseUrls.evaluateStartup(baseUrls.READ_FILE);
  const literal = fs.readFileSync(path.join(srcDir, 'base-urls.js'), 'utf8');
  const probe = {
    packageKind: boot.packageKind,
    ok: boot.ok,
    stop: boot.stop,
    reason: boot.reason,
    fallbackToProduction: boot.fallbackToProduction,
    consoleUrl: boot.consoleUrl || '',
    touchesProductionHost: JSON.stringify(boot).includes('qfremote.top')
  };
  if (flavor.BUILD_FLAVOR !== 'production') die(kind + ' staging 的 BUILD_FLAVOR=' + flavor.BUILD_FLAVOR);
  if (kind === 'production') {
    const check = spawnSync(process.execPath, [
      path.join(windowsDir, 'tools', 'check-build-flavor.js'),
      '--flavor', 'production', '--windows-dir', srcDir
    ], { encoding: 'utf8' });
    process.stdout.write(check.stdout || '');
    process.stderr.write(check.stderr || '');
    if (check.status !== 0) die('普通包 check-build-flavor 未通过');
    if (baseUrls.PACKAGE_KIND !== 'production') die('普通包 PACKAGE_KIND=' + baseUrls.PACKAGE_KIND);
    if (literal.includes("const PACKAGE_KIND = 'isolation';")) die('普通包混入 isolation 身份常量');
    if (boot.packageKind !== 'production' || boot.stop !== false || boot.ok !== true) die('普通包启动探针不是 production');
    if (fs.existsSync(path.join(srcDir, 'isolation-base.json'))) die('普通包 staging 混入 isolation-base.json');
  } else {
    if (baseUrls.PACKAGE_KIND !== 'isolation') die('隔离包 PACKAGE_KIND=' + baseUrls.PACKAGE_KIND);
    if (!literal.includes("const PACKAGE_KIND = 'isolation';")) die('隔离包 staging 没有 isolation 身份常量');
    if (literal.includes("const PACKAGE_KIND = 'production';")) die('隔离包 staging 仍保留 production 身份常量');
    if (!(boot.stop === true && boot.ok === false && boot.fallbackToProduction === false && boot.packageKind === 'isolation')) {
      die('隔离包无获准配置时没有停止：' + JSON.stringify(probe));
    }
    if (probe.touchesProductionHost || probe.consoleUrl) die('隔离包停止结果回落了正式站');
    if (fs.existsSync(path.join(srcDir, 'isolation-base.json'))) die('隔离包脚本不应自行写入获准配置');
  }
  const artifactBase = kind === 'production'
    ? 'QFRemote-win-production-' + pkg.version + '-unsigned'
    : 'QFRemote-win-isolation-' + pkg.version + '-unsigned';
  const asarCli = findAsarCli(opts.asarCli);
  const asar = tryAsar(asarCli, srcDir, path.join(opts.outDir, kind, artifactBase + '.asar'));
  if (asar.packed) {
    const listedSet = new Set(asar.listedPaths);
    const missingInAsar = files.filter((f) => !listedSet.has(f));
    if (missingInAsar.length) die(kind + ' ASAR 缺组件：' + JSON.stringify(missingInAsar));
    asar.fileCount = files.length;
    asar.entryCount = asar.listedPaths.length;
    delete asar.listedPaths;
  }
  const receipt = {
    kind,
    version: pkg.version,
    productName: pkg.build && pkg.build.productName,
    installerArtifactName: pkg.build && pkg.build.artifactName,
    installerBuilt: false,
    buildFlavor: flavor.BUILD_FLAVOR,
    packageKindLiteral: baseUrls.PACKAGE_KIND,
    componentCount: files.length,
    components: rows,
    startupProbe: probe,
    asar,
    missingTools: missingTools(),
    notAnInstaller: true
  };
  fs.writeFileSync(path.join(opts.outDir, kind, 'RECEIPT.json'), JSON.stringify(receipt, null, 2));
  console.log('stage-package-kind: ' + kind +
    ' files=' + files.length +
    ' PACKAGE_KIND=' + baseUrls.PACKAGE_KIND +
    ' stop=' + boot.stop +
    ' fallback=' + boot.fallbackToProduction +
    ' asar=' + (asar.packed ? asar.sha256 : asar.reason));
  return receipt;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!['production', 'isolation', 'both'].includes(args.kind)) die('--kind 只能是 production|isolation|both');
  const windowsDir = args.windowsDir || path.join(__dirname, '..');
  const outDir = args.outDir || path.join(windowsDir, 'build', 'package-kind');
  fs.mkdirSync(outDir, { recursive: true });
  const kinds = args.kind === 'both' ? ['production', 'isolation'] : [args.kind];
  const summary = { outDir, kinds: {} };
  for (const kind of kinds) {
    summary.kinds[kind] = stageOne({
      kind, windowsDir, outDir, asarCli: args.asarCli
    });
  }
  fs.writeFileSync(path.join(outDir, 'SUMMARY.json'), JSON.stringify({
    outDir,
    productionSha: summary.kinds.production && summary.kinds.production.asar && summary.kinds.production.asar.sha256 || null,
    isolationSha: summary.kinds.isolation && summary.kinds.isolation.asar && summary.kinds.isolation.asar.sha256 || null,
    productionStop: summary.kinds.production && summary.kinds.production.startupProbe,
    isolationStop: summary.kinds.isolation && summary.kinds.isolation.startupProbe,
    missingTools: missingTools(),
    installerBuilt: false
  }, null, 2));
  console.log('stage-package-kind: DONE out=' + outDir);
}

main();
