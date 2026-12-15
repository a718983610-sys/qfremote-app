'use strict';
/*
 * 同一脚本铺出的普通包 / 隔离包实际文件。不启动 Electron，不打安装器。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-kind-'));
const script = path.join(__dirname, '..', 'scripts', 'stage-package-kind.js');
const run = spawnSync(process.execPath, [script, '--kind', 'both', '--out-dir', out], { encoding: 'utf8' });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) {
  console.log(JSON.stringify({ pass: false, status: run.status }));
  process.exit(1);
}
const summary = JSON.parse(fs.readFileSync(path.join(out, 'SUMMARY.json'), 'utf8'));
const prod = JSON.parse(fs.readFileSync(path.join(out, 'production', 'RECEIPT.json'), 'utf8'));
const iso = JSON.parse(fs.readFileSync(path.join(out, 'isolation', 'RECEIPT.json'), 'utf8'));
const prodSrc = fs.readFileSync(path.join(out, 'production', 'staged', 'base-urls.js'), 'utf8');
const isoSrc = fs.readFileSync(path.join(out, 'isolation', 'staged', 'base-urls.js'), 'utf8');
const repoSrc = fs.readFileSync(path.join(__dirname, '..', 'base-urls.js'), 'utf8');
const cases = {
  production_identity: prod.packageKindLiteral === 'production' && prod.buildFlavor === 'production' && prod.startupProbe.stop === false && prodSrc.includes("const PACKAGE_KIND = 'production';") && !prodSrc.includes("const PACKAGE_KIND = 'isolation';"),
  production_has_no_isolation_config: !prod.components.some((c) => c.path === 'isolation-base.json') && !fs.existsSync(path.join(out, 'production', 'staged', 'isolation-base.json')),
  isolation_stops_without_approved_config: iso.packageKindLiteral === 'isolation' && iso.startupProbe.stop === true && iso.startupProbe.ok === false && iso.startupProbe.fallbackToProduction === false && iso.startupProbe.reason === 'missing-config' && iso.startupProbe.consoleUrl === '' && iso.startupProbe.touchesProductionHost === false && isoSrc.includes("const PACKAGE_KIND = 'isolation';"),
  repo_file_stays_production: repoSrc.includes("const PACKAGE_KIND = 'production';") && !repoSrc.includes("const PACKAGE_KIND = 'isolation';"),
  not_an_installer: prod.installerBuilt === false && iso.installerBuilt === false && summary.installerBuilt === false,
  same_component_count: prod.componentCount === iso.componentCount && prod.componentCount > 0,
  version_3: prod.version === '3.0.0' && iso.version === '3.0.0'
};
const pass = Object.values(cases).every(Boolean);
console.log(JSON.stringify({ pass, out, cases, productionProbe: prod.startupProbe, isolationProbe: iso.startupProbe, asar: { production: prod.asar, isolation: iso.asar }, missingTools: summary.missingTools }));
process.exit(pass ? 0 : 1);
