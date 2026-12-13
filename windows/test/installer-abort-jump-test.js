'use strict';
// 安装器 P0（2026-12-13 真机实证）：StrCmp $A1ClearFailed "1" 0 +2 只跳过
// Call，落点正是 Abort，成功/失败两分支都 Abort，全新/升级安装全中止。
// 静态断言：成功分支越过 Call+Abort，失败分支仍 Call 后 Abort，
// 且全文件无同类相对跳转缺陷（跳过条数不足、落点为 Abort）。
const fs = require('fs');
const path = require('path');
const nsi = fs.readFileSync(path.join(__dirname, '..', 'installer.nsi'), 'utf8');
const lines = nsi.split(/\r?\n/);
let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; console.log('ok  -', name); } else { fail++; console.log('FAIL-', name); } }
const isCode = (l) => { const t = l.trim(); return t && !t.startsWith(';') && !/^[A-Za-z0-9_.]+:$/.test(t); };
const nextCode = (i, n) => { const out = []; for (let j = i + 1; j < lines.length && out.length < n; j++) if (isCode(lines[j])) out.push({ idx: j, text: lines[j].trim() }); return out; };

// 1+2. A1ClearFailed 分支
const i = lines.findIndex((l) => /StrCmp\s+\$A1ClearFailed\s+"1"/.test(l) && l.includes('0'));
ok('找到 A1ClearFailed 分支', i >= 0);
const after = i >= 0 ? nextCode(i, 3) : [];
ok('失败分支先 Call A1RestoreOldLea', !!after[0] && /^Call\s+A1RestoreOldLea/.test(after[0].text));
ok('失败分支随后 Abort', !!after[1] && /^Abort\s/.test(after[1].text));
let successSkips = false;
if (i >= 0) {
  const m = lines[i].match(/([+-]\d+)\s*$/);
  const label = lines[i].trim().split(/\s+/).pop();
  if (m) successSkips = parseInt(m[1], 10) >= 3; // +3 跳过 Call+Abort 两条
  else {
    const li = lines.findIndex((l, j) => j > i && l.trim() === label + ':');
    successSkips = li > (after[1] ? after[1].idx : -1);
  }
}
ok('成功分支越过 Call 与 Abort 两条', successSkips);

// 3. 全文件相对跳转审计：条件跳转 +N 落点（第 N-1 条后续代码）不得为 Abort
//    且其前一条不得是同块 Call（即受控块被截断）。正确写法 +3 跳两条落点在块外。
const jumpRe = /^\s*(StrCmpS?|IfErrors|IfFileExists|IntCmpU?|IfSilent|IfAbort|IfRebootFlag)\b.*\s([+-]\d+)\s*$/;
const defects = [];
lines.forEach((l, idx) => {
  const m = l.match(jumpRe);
  if (!m) return;
  const off = parseInt(m[2], 10);
  if (off < 2) return;
  const seq = nextCode(idx, off); // 跳过 off-1 条，落点为 seq[off-2] 的下一条
  const landing = seq[off - 2] && nextCode(seq[off - 2].idx, 1)[0];
  const skippedLast = seq[off - 2];
  if (landing && /^Abort\s/.test(landing.text) && skippedLast && /^Call\s/.test(skippedLast.text)) {
    defects.push(idx + 1);
  }
});
ok('全文件无同类相对跳转 Abort 缺陷' + (defects.length ? ' (行 ' + defects.join(',') + ')' : ''), defects.length === 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
