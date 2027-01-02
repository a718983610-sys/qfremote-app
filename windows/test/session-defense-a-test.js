'use strict';
/*
 * QFRemote 会话防御 (a) 单测（2027-01-02 同步现行架构）：
 * 旧控制面会话绑定校验（control.ashx 探针、applyControlNodes、
 * checkSessionIdentity 等）已随旧传输退役从 server/webapp 移除，
 * 本测试改为守退役面不回潮，并继续实测仍在用的映射/帧匹配函数
 * （均 brace 抽取自发版源码，在 vm 沙箱里跑，不是副本）：
 *   A. 退役控制面函数与 control.ashx/meshrelay 字面量在发版源码中不存在；
 *      buildSessionFrame 只走 QFCore 网关渲染，无身份探针门。
 *   B. bareNodeId / ensureNodeMap / applyLockDevices 映射行为：
 *      裸 id、同名歧义、旧条目清理、裸 id 反查。
 *   C. fetchNodeMap 退役目录恒返 unavailable 新鲜空结果，不拨旧通道。
 *   D. frameNodeMatches：无 currentNode 放行、同 id 匹配、异 id 不匹配。
 * 结果写 JSON 到 QFTEST_OUT，退出码 0=通过。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const OUT = process.env.QFTEST_OUT || '/tmp/qfr-defense-a/session-defense-a-result.json';
const result = { cases: {}, pass: false };
const ok = (name, cond, extra) => { result.cases[name] = Object.assign({ pass: !!cond }, extra || {}); };
const WEBAPP_DIR = path.join(__dirname, '..', '..', 'server', 'webapp');
const ASSETS = JSON.parse(fs.readFileSync(path.join(WEBAPP_DIR, 'ASSETS.json'), 'utf8')).files;
const SRC = path.join(WEBAPP_DIR, (ASSETS && ASSETS['app.js']) || 'app.js');
const src = fs.readFileSync(SRC, 'utf8');

function extractFn(source, name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(');
  const m = re.exec(source);
  if (!m) throw new Error('not found: ' + name);
  let start = m.index;
  const before = source.slice(0, start).replace(/\s+$/, '');
  if (before.endsWith('async')) start = before.length - 5;
  let i = source.indexOf('{', m.index);
  let depth = 0;
  for (let j = i; j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}') { depth--; if (depth === 0) return source.slice(start, j + 1); }
  }
  throw new Error('unbalanced: ' + name);
}

(async () => {
  // ---- A：退役控制面不回潮 ----
  const retired = ['applyControlNodes', 'controlNodesContain', 'controlNodeGroups',
    'fetchControlNodes', 'probeControlSessionOnce', 'checkSessionIdentity', 'startSlowProbe'];
  for (const n of retired) {
    ok('A_retired_absent_' + n, !new RegExp('function\\s+' + n + '\\s*\\(').test(src));
  }
  ok('A_no_control_ashx', !src.includes('control.ashx'));
  ok('A_no_meshrelay', !src.includes('meshrelay'));
  const bsf = extractFn(src, 'buildSessionFrame');
  ok('A_buildSessionFrame_qfcore_only', bsf.includes('renderPendingCoreGateway')
    && !bsf.includes('identityCheck') && !bsf.includes('checkSessionIdentity'));

  // ---- B/C/D：沙箱实跑现行函数 ----
  const ctx = vm.createContext({ console, Map, Set, Date, Promise });
  vm.runInContext('let nodeMapCache = null; const Sess = { nodeid: "abc" };', ctx);
  for (const n of ['bareNodeId', 'ensureNodeMap', 'applyLockDevices', 'fetchNodeMap', 'frameNodeMatches']) {
    vm.runInContext(extractFn(src, n), ctx);
  }
  const run = (code) => vm.runInContext(code, ctx);

  ok('B1_bare_full', run('bareNodeId("node//abc")') === 'abc');
  ok('B2_bare_single', run('bareNodeId("node/abc")') === 'abc');
  ok('B3_bare_empty', run('bareNodeId("")') === '' && run('bareNodeId(null)') === '');
  run('applyLockDevices([{id:"node//abc",name:"A",owner:true},{id:"node//xyz",name:"B"}])');
  ok('B4_map_by_id', run('ensureNodeMap().byId.get("abc")') === 'A');
  ok('B5_map_by_name', run('ensureNodeMap().byName.get("B")') === 'node//xyz');
  ok('B6_lock_status_ok', run('ensureNodeMap().lockStatus') === 'ok');
  run('applyLockDevices([{id:"node//abc",name:"A2",owner:true},{id:"node//dup",name:"A2"}])');
  ok('B7_ambig_name_removed', run('ensureNodeMap().byName.has("A2")') === false
    && run('ensureNodeMap().ambig.has("A2")') === true);
  ok('B8_stale_entry_cleared', run('ensureNodeMap().byId.has("xyz")') === false);
  run('applyLockDevices([{id:"",name:"NoId"},{id:"node//abc",name:"A",owner:true}])');
  ok('B9_no_id_skipped', run('ensureNodeMap().lockDevices.length') === 1);

  const nm = await run('fetchNodeMap()');
  ok('C1_fetchNodeMap_unavailable', nm && nm.lockStatus === 'unavailable' && nm.at === 0
    && nm.lockDevices.length === 0 && nm.byId.size === 0);

  ok('D1_frame_no_current', run('frameNodeMatches({})') === true);
  ok('D2_frame_match', run('frameNodeMatches({currentNode:{_id:"node//abc"}})') === true);
  ok('D3_frame_mismatch', run('frameNodeMatches({currentNode:{_id:"node//other"}})') === false);
  ok('D4_frame_empty_id', run('frameNodeMatches({currentNode:{_id:""}})') === true);

  const allPass = Object.values(result.cases).every((c) => c.pass);
  result.pass = allPass;
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ pass: allPass, cases: Object.keys(result.cases).length, failed: Object.entries(result.cases).filter(([, c]) => !c.pass).map(([k]) => k) }, null, 2));
  process.exit(allPass ? 0 : 1);
})().catch((e) => {
  result.error = String(e && e.stack || e);
  try { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(result, null, 2)); } catch (e2) {}
  console.error(e);
  process.exit(1);
});
