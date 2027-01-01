'use strict';
/*
 * QFRemote 收编设备页与会话视图——纯逻辑层（2.3.2 收编 Windows 线新增）
 * ================================================================
 * 站长口径（2026-10-26 11:41–11:47）：旧版底层与功能收进新版，界面必须
 * 符合新版、能融合、不许一旧一新；主要功能不许藏深——点设备直达桌面，
 * 设备页首行「连接」主按钮＋「文件管理」带字次按钮、终端等带字跟随；
 * 主链 ≤3 下、零二次登录；旧版页面在产品内不再出现。
 *
 * 本模块只管三件事（不碰 Electron，main.js 负责落到真实视图上）：
 *  1) 会话深链：复用既有会话通道（控制台源 control/relay 不动），
 *     地址形态与抢修定版一致——/?node=<裸节点id>&viewmode=<页签>
 *     （10 设备页 / 11 桌面 / 12 终端 / 13 文件）；gotonode 冷链在本
 *     构建不可达，永不生成（抢修 PATCH-NOTE 留档口径）。
 *  2) 设备清单模型：控制台控制通道（/control.ashx）nodes 应答的归一
 *     化——分组、名称、在线/电源状态；取不到的字段不冒充。
 *  3) 探针与归一同源：控制通道探针由主进程以函数源码串（buildProbeCall，
 *     与 autologin.js 的 DETECT_JS 同手法）注入已登录的控制台视图执行，
 *     应答回主进程用本模块 normalizeNodes 归一后下发设备页——全程只有
 *     一份协议实现。本地页直连 WS 握手带不上会话 cookie、会被服务端
 *     以 noauth 关闭（2026-10-26 真环境实测），故不走页面直连。
 *
 * 点击计量（主链）：登录后落设备页（0）→ 点设备卡片（1）→ 点「连接」
 * （2）→ 桌面在壳内会话视图打开。全程不整页跳原生页、不二次登录。
 */

const CONTROL_WS_PATH = '/control.ashx';
const PROBE_RESPONSE_ID = 'qf-nodes-probe';
const PROBE_ACTION = 'nodes';

// 会话页签（legacy relay 原生页签号，抢修实测 10/11/12 冷启绑定；
// 13=文件与原生页 p13 文件面板同号，冷启绑定待真环境复核）
const VIEWMODES = { device: 10, desktop: 11, terminal: 12, files: 13 };
const MODE_LABELS = { desktop: '远程桌面', terminal: '远程终端', files: '文件管理', device: '设备信息' };

// 节点 id 归一：控制通道与锁桥给的都是 node// 前缀全形，深链只认裸 id
function bareNodeId(id) {
  const s = String(id == null ? '' : id);
  return s.replace(/^node\/\//, '');
}

// 会话深链：base 为控制台源（含尾斜杠与否都可），mode 见 VIEWMODES。
// 非法 mode / 空 id 一律返回 null（调用方据此停手，不生成坏链）。
function sessionUrl(base, nodeId, mode) {
  const vm = VIEWMODES[mode];
  const bare = bareNodeId(nodeId);
  if (!vm || !bare) return null;
  let b = String(base || '');
  if (!b) return null;
  if (!/\/$/.test(b)) b += '/';
  return b + '?node=' + encodeURIComponent(bare) + '&viewmode=' + vm;
}

/*
 * 控制通道 nodes 应答归一（页面与主进程共用同一份实现，见 buildPageLib）。
 * 入参 grouped：{ <分组id>: [节点, ...] }；meshes：{ <分组id>: {name} }（可缺）。
 * 节点字段按 legacy relay 实际下发取：_id / name / rname / host / conn / pwr / desc。
 * conn 是连接位图，低位为设备 agent 在线；组合值 3 仍包含此位。
 * 其它非零通道／旧式真值保留 connecting，缺失或非位图不猜在线。status ∈ online | connecting | offline。
 * 本函数必须自包含（不引用模块作用域），因为要被序列化进页面执行。
 */
function normalizeNodes(grouped, meshes) {
  const groups = [];
  let total = 0;
  let onlineCount = 0;
  let incomplete = !grouped || typeof grouped !== 'object' || Array.isArray(grouped);
  const g = incomplete ? {} : grouped;
  const m = (meshes && typeof meshes === 'object') ? meshes : {};
  for (const gid of Object.keys(g)) {
    if (!Array.isArray(g[gid])) { incomplete = true; continue; }
    const arr = g[gid];
    const devices = [];
    for (const n of arr) {
      if (!n || typeof n._id !== 'string' || !n._id.trim()) { incomplete = true; continue; }
      const fullId = String(n._id);
      const mask = Number.isSafeInteger(n.conn) && n.conn >= 0 ? n.conn : 0;
      const online = (mask % 2) === 1;
      const dev = {
        id: fullId.replace(/^node\/\//, ''),
        fullId,
        name: String(n.name || n.rname || ''),
        host: String(n.host || ''),
        desc: String(n.desc || ''),
        online,
        status: online ? 'online' : (n.conn ? 'connecting' : 'offline'),
        power: (typeof n.pwr === 'number') ? n.pwr : null
      };
      devices.push(dev);
      total++;
      if (dev.online) onlineCount++;
    }
    devices.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    const gname = (m[gid] && m[gid].name) ? String(m[gid].name) : '';
    groups.push({ id: String(gid), name: gname, devices });
  }
  groups.sort((a, b) => {
    if (a.devices.length !== b.devices.length) return b.devices.length - a.devices.length;
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
  });
  return incomplete ? { groups, total, onlineCount, incomplete } : { groups, total, onlineCount };
}

/*
 * 控制通道探针（在设备页里执行，与网页版控制台 fetchControlNodes 同协议）：
 * 连 wss://<控制台源>/control.ashx（页面所在分区会话自动带控制台 cookie，
 * 即单点登录的既有会话，不产生第二次登录），发 nodes 探针，按
 * responseid 收应答；超时/出错安静返回 null，页面据此给重试态，不冒充空列表。
 * 本函数必须自包含（不引用模块作用域），因为要被序列化进页面执行。
 */
function probeNodes(wsUrl, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let ws = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { if (ws) ws.close(); } catch (e) { /* ignore */ }
      resolve(v || null);
    };
    let timer = null;
    try {
      ws = new WebSocket(wsUrl);
    } catch (e) { resolve(null); return; }
    timer = setTimeout(() => finish(null), (typeof timeoutMs === 'number' && timeoutMs > 0) ? timeoutMs : 6000);
    ws.onopen = () => {
      try { ws.send(JSON.stringify({ action: 'nodes', responseid: 'qf-nodes-probe' })); }
      catch (e) { clearTimeout(timer); finish(null); }
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg && msg.responseid === 'qf-nodes-probe') {
        clearTimeout(timer);
        // 保留缺字段/业务错误，不把失败应答强制转换成真实的空清单。
        const invalid = msg.error || (msg.ok !== undefined && msg.ok !== true) || (msg.action != null && msg.action !== 'nodes');
        finish({ nodes: invalid ? null : msg.nodes, meshes: msg.meshes || {} });
      }
    };
    ws.onerror = () => { clearTimeout(timer); finish(null); };
    ws.onclose = () => { clearTimeout(timer); finish(null); };
  });
}

// 页面库源码串：与单测同一份实现（normalizeNodes＋probeNodes）的序列化
// 形态，备其它页面上下文复用。
function buildPageLib() {
  return '(function(){' +
    'var normalizeNodes = ' + normalizeNodes.toString() + ';' +
    'var probeNodes = ' + probeNodes.toString() + ';' +
    'window.qfDevLib = { normalizeNodes: normalizeNodes, probeNodes: probeNodes };' +
    '})();';
}

// 探针调用串：主进程把 probeNodes 注入「已登录的控制台视图」页面上下文
// 执行——同源上下文自带控制台会话（本地 file:// 页的 WS 握手带不上会话
// cookie、会被服务端以 noauth 关闭，2026-10-26 真环境实测），这与网页版
// 控制台在自家页面里发探针是同一条路。返回 Promise<{nodes,meshes}|null>。
function buildProbeCall(wsUrl, timeoutMs) {
  return '(' + probeNodes.toString() + ')(' + JSON.stringify(String(wsUrl || '')) + ',' +
    ((typeof timeoutMs === 'number' && timeoutMs > 0) ? Math.floor(timeoutMs) : 6000) + ')';
}

// 主链点击计量（自验与督导终审共用口径）：登录完成落设备页之后的步数。
// 任一步增加都必须在本表显形，不许把点击藏进菜单/分栏。
function mainChain() {
  return [
    { step: 'land-devices', label: '登录后落新版设备页', clicks: 0 },
    { step: 'pick-device', label: '点设备卡片（详情在本页展开，不跳页）', clicks: 1 },
    { step: 'connect', label: '点「连接」，桌面在壳内会话视图打开', clicks: 1 }
  ];
}
function mainChainClicks() {
  return mainChain().reduce((s, x) => s + x.clicks, 0);
}

// r11②：探针有界重试（纯逻辑，可单测）。首刷时控制台视图可能还在
// 登录后导航/重建中，WS 探针会抢跑失败（null），而手动点“重新读取”
// 时页面已就绪、一次即成——r10 的偶发“没能读取到设备列表”即此竞速。
// 在主进程侧自动重试最多 3 次、间隔 1 秒：只重试“探针无应答”，
// 不重试“未登录/无视图”等确定性失败（调用方在调前已排除）；
// probeFn 收 attempt（1 起），调用方可据此缩短后几次的探针超时，
// 避免真故障时总耗时膨胀（首试 6s、后试 4s：最坏 6+1+4+1+4=16s，
// 其中加载态一直显示“正在读取”，不是报错态）。
// 返回 { value, attempts, threw }：threw 表示最后一次尝试是否抛错，
// 供调用方区分 probe-timeout（无应答）与 probe-exec-failed（执行错）。
async function probeWithRetry(probeFn, attempts, delayMs) {
  const n = (typeof attempts === 'number' && attempts > 0) ? Math.floor(attempts) : 3;
  const gap = (typeof delayMs === 'number' && delayMs >= 0) ? delayMs : 1000;
  let last = null;
  let threw = false;
  for (let i = 1; i <= n; i++) {
    let v = null;
    threw = false;
    try { v = await probeFn(i); } catch (e) { v = null; threw = true; }
    if (v && typeof v === 'object') return { value: v, attempts: i, threw: false };
    last = v;
    if (i < n) await new Promise((r) => setTimeout(r, gap));
  }
  return { value: last, attempts: n, threw };
}

module.exports = {
  CONTROL_WS_PATH, PROBE_RESPONSE_ID, PROBE_ACTION, VIEWMODES, MODE_LABELS,
  bareNodeId, sessionUrl, normalizeNodes, probeNodes, buildPageLib, buildProbeCall,
  probeWithRetry,
  mainChain, mainChainClicks
};
