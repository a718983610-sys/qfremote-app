'use strict';
/*
 * 会话顶栏状态真值判定（纯逻辑，不碰 Electron）。
 *
 * 口径（2026-12-14 修复 Windows 假已连）：
 *  - 页面载入完成（did-finish-load）不是远控已连证据：桌面模式只保持
 *    connecting；非桌面模式（terminal/files/device）无桌面 State 证据，
 *    只报中性态 loaded（页面已载入），永不借桌面判据报 connected。
 *  - connected 只认 watchdog DETECT 的严格 ok（#deskstatus 已连接可见
 *    + currentNode/desktop 节点一致 + 双 State===3），且页面 node 必须
 *    与会话目标 nodeId 一致（防连错机）。
 *  - 已 connected 后连续 2 拍坏信号才降级（避页面切换残影）：
 *    login→failed，其余（disconnected/partial/unknown/节点不符）→lost。
 *  - connecting 超时未获 ok→failed，不无限转圈也不假绿；之后真 ok
 *    仍可回 connected（用户手动点连接恢复的路径不堵死）。
 */

const CONNECT_TIMEOUT_MS = 120000; // 与 watchdog 5 次重连退避总时长对齐量级
const BAD_STREAK_LIMIT = 2;

function bareNodeId(id) {
  return String(id == null ? '' : id).replace(/^node\/\//, '');
}

// 整页事件 → 状态。event: 'finish-load' | 'fail-load' | 'renderer-gone' | 'start-loading'
function stateOnPageEvent({ mode, event, url } = {}) {
  if (event === 'renderer-gone') return 'lost';
  if (event === 'fail-load') return 'failed';
  if (event === 'start-loading') return 'connecting';
  if (event === 'finish-load') {
    if (String(url || '').includes('offline.html')) return 'lost';
    return mode === 'desktop' ? 'connecting' : 'loaded';
  }
  return null;
}

/*
 * 一拍页面探测（watchdog DETECT 分类 + 页面 node）→ 下一状态。
 * 入参：mode、current（当前顶栏态）、detect（ok/login/disconnected/
 * partial/unknown）、pageNodeId、expectedNodeId、badStreak（连续坏拍数）、
 * connectingSince/now（毫秒，超时判定）、timeoutMs 可选。
 * 返回 { state, badStreak }。
 */
function nextSessionState(opts = {}) {
  const mode = opts.mode;
  const current = opts.current || 'connecting';
  const detect = opts.detect || 'unknown';
  const badStreak = Number.isInteger(opts.badStreak) ? opts.badStreak : 0;
  const timeoutMs = opts.timeoutMs > 0 ? opts.timeoutMs : CONNECT_TIMEOUT_MS;
  const timedOut = current === 'connecting' && opts.connectingSince > 0 &&
    opts.now > 0 && (opts.now - opts.connectingSince) >= timeoutMs;

  if (mode !== 'desktop') {
    // 非桌面：无已连证据可言。登录页是真失败信号；其余维持载入态，
    // 载入中（connecting）等 finish-load 事件翻 loaded，不在此假绿。
    if (detect === 'login') {
      const streak = badStreak + 1;
      return { state: streak >= BAD_STREAK_LIMIT ? 'failed' : current, badStreak: streak };
    }
    return { state: current === 'connected' ? 'loaded' : current, badStreak: 0 };
  }

  const nodeMatches = !!bareNodeId(opts.pageNodeId) &&
    bareNodeId(opts.pageNodeId) === bareNodeId(opts.expectedNodeId);
  if (detect === 'ok' && nodeMatches) return { state: 'connected', badStreak: 0 };

  // 坏信号：ok 但节点不符（连错机）与 disconnected/partial/unknown/login 同列。
  const streak = badStreak + 1;
  if (current === 'connected') {
    if (streak < BAD_STREAK_LIMIT) return { state: 'connected', badStreak: streak };
    return { state: detect === 'login' ? 'failed' : 'lost', badStreak: streak };
  }
  if (current === 'connecting') {
    if (detect === 'login' && streak >= BAD_STREAK_LIMIT) {
      return { state: 'failed', badStreak: streak };
    }
    if (timedOut) return { state: 'failed', badStreak: streak };
    return { state: 'connecting', badStreak: streak };
  }
  // lost/failed：等真 ok（上分支）或整页事件翻 connecting，不自愈假绿。
  return { state: current, badStreak: streak };
}

module.exports = { CONNECT_TIMEOUT_MS, BAD_STREAK_LIMIT, bareNodeId, stateOnPageEvent, nextSessionState };
