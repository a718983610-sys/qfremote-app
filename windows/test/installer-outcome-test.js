'use strict';
// Offline only. Check installer source contracts and run the actual soft-update
// handlers with inert app, updater and installer substitutes. Never run setup.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = process.argv[2] || path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r/g, '');
const inner = read('installer.nsi'), outer = read('installer-outer.nsi'), main = read('main.js');
const results = [];
function check(name, ok) { results.push({ name, pass: !!ok }); }
function section(source, start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error('Missing source boundary: ' + start);
  return source.slice(from, to + end.length);
}
function body(name) { return section(inner, 'Function ' + name + '\n', 'FunctionEnd'); }
const downgrade = section(body('.onInit'), 'IntCmp $R1 1', 'downgradeDone:');
const fail = inner.includes('Function QFRWriteFailedOutcome\n') ? body('QFRWriteFailedOutcome') : '';
check('downgrade stays blocked', /IntCmp \$R1 1 0 downgradeDone downgradeDone[\s\S]+\n\s*Abort\n/.test(downgrade));
check('downgrade reports before init abort', /Call QFRWriteFailedOutcome\s+Abort/.test(downgrade));
check('failure records report and notifies caller', /StrCpy \$R0 "failed"\s+Call QFRWriteInstallReport\s+Call A1WriteDoneFile/.test(fail));
check('cancel reports failure', body('QFRUserAbort').includes('Call QFRWriteFailedOutcome'));
check('section failure reports failure', body('.onInstFailed').includes('Call QFRWriteFailedOutcome'));
check('success report precedes ok receipt', /StrCpy \$R0 "ok"\s+Call QFRWriteInstallReport\s+Call A1WriteDoneFile/.test(body('.onInstSuccess')));
const init = body('.onInit');
for (const [option, field, fallback] of [['DESKTOP','Desktop','DESKTOP'],['PROGRAMS','Programs','SMPROGRAMS'],['TEMP','Temp','TEMP']]) {
  const parse = init.indexOf('"/QFR' + option + '=" $QFRUser' + field);
  const guard = init.indexOf('StrCmp $QFRUser' + field + ' "" 0 +2');
  const fill = init.indexOf('StrCpy $QFRUser' + field + ' $' + fallback);
  check(option + ' preserves explicit caller value with legacy fallback', parse >= 0 && guard > parse && fill > guard);
}
check('receipt remains unique and passed by original caller', outer.includes('GetTempFileName $DoneFile $TEMP') &&
  outer.includes('/QFRDONE="$DoneFile"') && outer.includes('/QFRTEMP="$TEMP"') && outer.includes('/D=$INSTDIR'));
check('abort if receipt unavailable before starting installer', /GetTempFileName \$DoneFile \$TEMP\s+IfErrors receiptUnavailable\s+StrCmp \$DoneFile "" receiptUnavailable/.test(outer) &&
  /receiptUnavailable:[\s\S]*?Abort /.test(outer));
check('direct non-zero result fails without polling', /waitDoneDirect:\s+StrCmp \$R1 "0" waitDone\s+Delete "\$DoneFile"\s+Goto installFailed/.test(outer));
check('outer does not promise unverified rollback', !/未留半装状态|已自动恢复旧版服务/.test(section(outer, 'installFailed:', 'installTimeout:')));
check('elevation boundaries unchanged', /^RequestExecutionLevel admin$/m.test(inner) && /^RequestExecutionLevel user$/m.test(outer) &&
  outer.includes('ExecShell "runas"') && outer.includes('StrCpy $R8 900') && outer.includes('StrCmp $R9 "ok" installOk'));
check('actual recovery path still attempted', /a1SvcFail:\s+Call A1WritePendingRepair\s+Call A1RestoreOldLea\s+Abort /.test(inner));

const handlers = {}, events = [];
const artifact = { file: 'synthetic.zip', kind: 'installer' };
const manifest = { version: '3.0.1', sha256: 'a'.repeat(64) };
let active = true, checks = 0, downloads = 0;
const env = {
  trustedOn: (channel, cb) => { handlers[channel] = cb; },
  IS_TEST: false, updateInstallMode: 'installed', updateChecking: false, updateDownloading: false,
  forceSnoozed: false, installerLaunchPending: false, hasActiveSession: () => active,
  updateState: { phase: 'downloaded', available: true, manifest, download: artifact },
  launchDownloadedInstaller: async file => { events.push(file); return true; },
  quitForInstaller: () => events.push('quit'), broadcastUpdate() {},
  app: { getVersion: () => '3.0.0', getPath: () => 'unused' },
  updateSettings: () => ({}), persistPendingUpdate() {}, updateFailures: 0, aboutWin: null,
  updater: {
    checkForUpdate: async () => { checks++; return { available: true, manifest: { version: '3.0.2' } }; },
    getUpdatePolicy: () => ({ askBeforeDownload: true, downloadKind: 'installer' }),
    downloadUpdate: async () => { downloads++; throw new Error('fixture failure'); }
  }
};
const handler = key => section(main, "trustedOn('" + key + "',", '\n});');
vm.runInNewContext([handler('qf-update-open'), handler('qf-update-download'),
  section(main, 'async function runUpdateCheck(', '\n}')].join('\n'), env);
(async () => {
  await handlers['qf-update-open']();
  const deferred = JSON.parse(JSON.stringify(env.updateState));
  check('active session blocks launch and quit', !events.length);
  check('active session retains verified package and install UI', env.updateState.phase === 'downloaded' &&
    env.updateState.download === artifact && /结束会话/.test(env.updateState.error));
  await env.runUpdateCheck(1, { auto: true });
  check('automatic retry leaves the package available', checks === 0 && env.updateState.download === artifact);
  active = false;
  await handlers['qf-update-open']();
  check('retry hands off once with no download', events.join(',') === 'synthetic.zip,quit' && downloads === 0);
  check('retry clears previous error', env.updateState.phase === 'installing' && !env.updateState.error);
  env.installerLaunchPending = false;
  env.updateState = { phase: 'downloading', manifest, download: null };
  env.updateDownloading = true;
  await env.runUpdateCheck(1);
  check('check cannot replace manifest during download', checks === 0 && env.updateState.manifest === manifest);
  env.updateDownloading = false;
  env.updateState = { phase: 'downloaded', manifest, download: artifact };
  await env.runUpdateCheck(1);
  check('new manifest releases stale file reference', !env.updateState.download && env.updateState.manifest.version === '3.0.2');
  await handlers['qf-update-download'](null, {confirmed:true});
  check('stale confirmation cannot start new version', env.updateState.phase === 'confirm-download' && downloads === 0);
  await handlers['qf-update-download'](null, {confirmed:true});
  check('fresh confirmation downloads once and reports interruption', downloads === 1 && env.updateState.phase === 'download-failed' && !env.updateState.download);
  const failed = results.filter(x => !x.pass).map(x => x.name);
  const report = { deferred, total: results.length, passed: results.length - failed.length, failed, results };
  if (process.env.QFTEST_OUT) fs.writeFileSync(process.env.QFTEST_OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({total: report.total, passed: report.passed, failed}));
  process.exitCode = failed.length ? 1 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; });
