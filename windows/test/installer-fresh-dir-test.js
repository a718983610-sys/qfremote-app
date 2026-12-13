'use strict';
// 安装器全新安装 P0（2026-12-13）：目录校验前置于停服/杀进程之前，
// 全新空目录放行，非空外来目录中止。静态断言（真机静默装另行验收）。
const fs = require('fs');
const path = require('path');
const nsi = fs.readFileSync(path.join(__dirname, '..', 'installer.nsi'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; console.log('ok  -', name); } else { fail++; console.log('FAIL-', name); } }
const sec = nsi.indexOf('Section "QFRemote" SEC_MAIN');
const validate = nsi.indexOf('unDirBad:', sec);
const stopSvc = nsi.indexOf("nsExec::ExecToStack 'sc stop QFRLEA'", sec);
const kill = nsi.indexOf("taskkill /F /IM QFRemote.exe", sec);
ok('目录校验在停服务之前', sec >= 0 && validate > sec && validate < stopSvc);
ok('目录校验在强杀进程之前', validate < kill);
ok('全新空目录放行分支在位', nsi.includes('unDirFresh:') && nsi.includes('FindFirst $R3 $R4'));
ok('旧版 exe/卸载器升级放行', nsi.includes('IfFileExists "$INSTDIR\\QFRemote.exe" unDirOk')
  && nsi.includes('IfFileExists "$INSTDIR\\Uninstall QFRemote.exe" unDirOk'));
ok('非空外来目录中止文案', nsi.includes('所选目录非空且不是 QFRemote 旧版目录'));
ok('旧校验点不再重复 Abort', (nsi.match(/安装目录校验失败/g) || []).length === 1);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
