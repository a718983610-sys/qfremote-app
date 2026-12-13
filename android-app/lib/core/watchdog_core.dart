import 'dart:async';

/// QFRemote 连接看护（watchdog）——「断线不顾一切自动重连」的 Dart 平移版，
/// 判定逻辑与重试策略与 Windows 版 watchdog.js 逐条对齐：
///
///   1. 登录页豁免：页面上有可见的密码输入框 → 判定 'login'，看护不介入。
///   2. 双标记同现才算断开：文本含「已断线/已断开/未连接/Disconnected/
///      Not connected」子串（QF-06：文案带后缀如“已断线，请重试”时全等
///      判不到，改归一化后子串匹配；按钮标签不用子串——“连接”是“断开
///      连接”的子串，子串会误点断开按钮，按钮仍用归一化后全等）的可见
///      叶子元素，与可见的断线恢复按钮，必须同时出现；
///      只出现一个判定 'partial'，持续 12 秒升级为 disconnected（2.4.5 B10）。
///      QF-05（3.0.0 中组）：恢复按钮的认定与点击脚本 kClickJs 用同一集合——
///      「连接／重新连接／Connect／Reconnect」文本，或 data-act="retry"，
///      或文本「重试」。旧版检测只认前一组、点击只认后一组，掩码里只有
///      「重试」时检测能报 disconnected、点击却找不到目标，自愈不闭环。
///      QF-06（3.0.0 低组）：visible() 除自身尺寸外沿祖先链查 display/
///      visibility 与 overflow 裁剪，父级裁掉的元素不再误判可见。
///   2b. 会话 iframe 分支：同源时读 #qfFrame 内 #deskstatus/#Desk；
///      跨域/读不到返回 'unknown'；顶层含「正在建立会话…」且无画布时
///      判定 'connecting'，持续 25 秒回调 onConnectingStuck（2.4.5 A1）。
///   3. 两次确认：连续两次轮询都判定 'disconnected' 才真正去点按钮。
///   4. 点击目标（B10 返修）：点会话掩码的「重试」按钮
///     （`data-act="retry"` 优先，文本「重试」后备），不是「连接／
///      重新连接」——掩码里没有那两个按钮。点前校验祖先含 #qfFrame
///      或 .qf-session-layer；掩码无「重试」时返回 'no-retry-button'
///      并记日志，不静默吞掉；点后 2 秒复核并记 reconnect-click-noop。
///
/// 重试策略（不设次数上限、永不放弃、但不疯狂刷屏）：
///   - 轮询间隔 pollMs（默认 4 秒）；
///   - 每次点击后进入冷却，冷却从 backoffStartMs（默认 5 秒）起每次翻倍，
///     封顶 backoffMaxMs（默认 30 秒）：5s→10s→20s→30s→30s…
///   - 检测恢复 'ok' 后，退避与确认计数全部清零；
///   - 全程不弹任何对话框，状态只经 onStatus 回调交给工具栏显示一行小字。

/// 页面内状态检测脚本（与 Windows 版 DETECT_JS 原样一致）：
/// 返回 'login' | 'disconnected' | 'partial' | 'ok' |
/// 'connected-wait-render' | 'connecting'
/// （S-042/R-06：'connected-wait-render'＝#deskstatus 已是 Connected
/// 但框内／顶层均无 #Desk 画布——会话握手已通、画面尚未就绪，不许再
/// 报 ok；Dart 侧给 8–15 秒渲染宽限期，到期仍无画面报“连接已建立，
/// 画面尚未就绪”并提供重协商／重连）。
/// 2.4.5 B10：增加 iframe 分支（同源时读会话框 #qfFrame 的 contentDocument
/// 里的 #deskstatus 与 #Desk 尺寸；跨域/读不到时返回 'unknown' 而非 'ok'，
/// 不假报正常）与 'connecting' 态（顶层含「正在建立会话…」且无 #Desk 画布；
/// 持续超 25 秒由 Dart 侧升级为 connecting-stuck，见 WatchdogCore）。
/// 登录豁免收紧（B10）：只在顶层 URL 为控制台根路径且 #loginpanel 可见
/// 时豁免，不再以「任意可见密码框」为准（会话页/设置页的密码框不再豁免）。
const String kDetectJs = r'''(function () {
  function visible(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    if (!r || r.width === 0 || r.height === 0) return false;
    var s = window.getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    // QF-06：只看自身尺寸会误判——父级 overflow:hidden 裁剪、或祖先
    // display:none/visibility:hidden 时元素本身仍有布局尺寸。沿祖先链
    // 查：任一祖先藏起来即不可见；overflow 裁剪且元素矩形与祖先矩形
    // 完全不交叠即被裁掉（fixed 定位元素不受祖先 overflow 约束，跳过
    // 裁剪判定）。近似判定，只用于“断线标记是否真能被用户看见”。
    var fixed = s.position === 'fixed';
    var n = el.parentElement;
    while (n) {
      var ns = window.getComputedStyle(n);
      if (ns.display === 'none' || ns.visibility === 'hidden' || ns.visibility === 'collapse') return false;
      if (!fixed) {
        var ov = ns.overflow + ' ' + ns.overflowX + ' ' + ns.overflowY;
        if (ov.indexOf('hidden') >= 0 || ov.indexOf('clip') >= 0 || ov.indexOf('scroll') >= 0 || ov.indexOf('auto') >= 0) {
          var ar = n.getBoundingClientRect();
          if (r.right <= ar.left || r.left >= ar.right || r.bottom <= ar.top || r.top >= ar.bottom) return false;
        }
      }
      n = n.parentElement;
    }
    return true;
  }
  // QF-06：文本归一化（去全部空白）——状态文案带后缀/换行时全等判不到。
  function norm(t) { return (t || '').replace(/\s+/g, ''); }
  // 状态文本用子串匹配：含任一 STATUS 即命中（如“已断线，请重试”）。
  function statusText(t) {
    var nt = norm(t);
    for (var i = 0; i < STATUS.length; i++) { if (nt.indexOf(norm(STATUS[i])) >= 0) return true; }
    return false;
  }
  // 按钮标签用归一化后全等：不用子串——“连接”是“断开连接”的子串，
  // 子串匹配会把“断开连接”按钮误认成恢复按钮。
  function btnText(t, list) {
    var nt = norm(t);
    for (var i = 0; i < list.length; i++) { if (norm(list[i]) === nt) return true; }
    return false;
  }
  var isRoot = location.pathname === '/' || location.pathname === '';
  var loginPanel = document.getElementById('loginpanel');
  if (isRoot && loginPanel && visible(loginPanel)) return 'login';
  var STATUS = ['已断线', '已断开', '未连接', 'Disconnected', 'Not connected'];
  var BTNS = ['连接', '重新连接', 'Connect', 'Reconnect'];
  function scanDoc(doc) {
    var statusHit = false, btnHit = false;
    var texts = doc.querySelectorAll('div, span, td, li, label, p');
    for (var i = 0; i < texts.length; i++) {
      var el = texts[i];
      if (el.children.length !== 0) continue;
      var t = (el.textContent || '').trim();
      if (statusText(t) && visible(el)) { statusHit = true; break; }
    }
    var btns = doc.querySelectorAll('button, a, input[type="button"], input[type="submit"]');
    for (var j = 0; j < btns.length; j++) {
      var b = btns[j];
      var bt = ((b.textContent || b.value || '') + '').trim();
      // QF-05：与 kClickJs 同一目标集合——「连接／重新连接」文本，或
      // data-act="retry"，或文本「重试」。只认前一组时掩码「重试」在
      // 检测侧不可见，断线自愈不闭环。
      var da = (b.getAttribute ? b.getAttribute('data-act') : null) || '';
      if ((btnText(bt, BTNS) || norm(bt) === '重试' || da === 'retry') && visible(b)) { btnHit = true; break; }
    }
    return {statusHit: statusHit, btnHit: btnHit};
  }
  // 会话 iframe 分支：会话断线文本在会话框内，顶层看不到。
  // RC-04: the SPA owns this outage or has stopped for a human decision.
  // Never spend a second budget on a disconnected subframe under its mask.
  if (document.querySelector('#qfViewer[data-qf-recovery]')) return 'unknown';
  var frame = document.querySelector('#qfFrame');
  var frameDoc = null, frameReadable = false;
  // S-042/R-06：框内 Connected 文本提升到终端判定用——裸分支已删，
  // 终端按“文本＋画布”二元判定，不许只凭文本报 ok。
  var fDeskTextTop = '';
  if (frame) {
    try { frameDoc = frame.contentDocument; frameReadable = !!frameDoc; } catch (e) { frameReadable = false; }
  }
  if (frame && !frameReadable) return 'unknown';
  if (frameDoc) {
    var fs = scanDoc(frameDoc);
    var fds = frameDoc.querySelector('#deskstatus');
    var fDesk = frameDoc.querySelector('#Desk');
    var fDeskText = fds ? (fds.textContent || '').trim() : '';
    fDeskTextTop = fDeskText;
    var fHasCanvas = false;
    if (fDesk) { var r = fDesk.getBoundingClientRect(); fHasCanvas = r.width > 0 && r.height > 0; }
    if (statusText(fDeskText)) fs.statusHit = true;
    if (fs.statusHit && fs.btnHit) return 'disconnected';
    if (fs.statusHit || fs.btnHit) return 'partial';
    if (fDeskText === 'Connected' && fHasCanvas) return 'ok';
    // S-042/R-06：裸 `Connected` 分支已删（第二分支不查画布使第一
    // 分支的检查无效，黑屏也报 ok）。Connected 无画布不立即回值，
    // 落到终端按“文本＋画布”二元判定为 'connected-wait-render'。
    // 框内既无断线标记也无 Connected：可能是正在建立，交给顶层 connecting 判定
  }
  var top = scanDoc(document);
  if (top.statusHit && top.btnHit) return 'disconnected';
  if (top.statusHit || top.btnHit) return 'partial';
  // 正在建立会话：顶层含掩码文本且（顶层或框内）无 #Desk 画布
  var maskHit = false;
  var all = document.querySelectorAll('div, span, td, li, label, p');
  for (var k = 0; k < all.length; k++) {
    var el2 = all[k];
    if (el2.children.length !== 0) continue;
    if (((el2.textContent || '').trim() === '正在建立会话…') && visible(el2)) { maskHit = true; break; }
  }
  var hasCanvas = false;
  var desk = document.querySelector('#Desk');
  if (desk) { var rr = desk.getBoundingClientRect(); hasCanvas = rr.width > 0 && rr.height > 0; }
  if (frameDoc) {
    var fd2 = frameDoc.querySelector('#Desk');
    if (fd2) { var rr2 = fd2.getBoundingClientRect(); hasCanvas = hasCanvas || (rr2.width > 0 && rr2.height > 0); }
  }
  if (maskHit && !hasCanvas) return 'connecting';
  // S-042/R-06 终端画布门：Connected 文本在、但顶层与框内均无画布时
  // 不许落到无条件 `return 'ok'`（旧终端兜底与 :131 同病），回
  // 'connected-wait-render' 走渲染宽限期通道；有画布才回 'ok'。
  if (fDeskTextTop === 'Connected') return hasCanvas ? 'ok' : 'connected-wait-render';
  return 'ok';
})()''';

/// 页面内点击脚本（2.4.5 B10 返修：点击链闭环版，不再沿用 Windows 版
/// CLICK_JS 的「连接／重新连接」目标——网页侧会话掩码里根本没有这
/// 两个按钮，旧脚本恒返回 false，自动重连等于没修）。
///
/// 点击链（检测到 disconnected → 点掩码「重试」→ 2 秒后复核）：
///   1. 目标是顶层会话层（.qf-session-layer）内掩码 #qfMask 的「重试」
///      按钮：优先按 `data-act="retry"` 定位（网页 app.js 约 1825 行，
///      `<button data-act="retry">重试</button>`），文本「重试」作后备。
///      evaluateJavascript 只跑在主框、够不着 iframe 内按钮是既定约
///      束，本脚本只在顶层文档内点，不绕开它。
///   2. 点前校验按钮祖先含 #qfFrame 或 .qf-session-layer（保留既有
///      祖先校验，不误点设备列表页的按钮）。
///   3. 掩码里没有「重试」按钮时（如已是 FAIL 态、掩码未展开）返回
///      'no-retry-button'（不是静默 false），Dart 侧记日志
///      `reconnect-click-no-retry-button`；点到返回 true，余者 false。
/// 返回：true | 'no-retry-button' | false。
const String kClickJs = r'''(function () {
  function visible(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    if (!r || r.width === 0 || r.height === 0) return false;
    var s = window.getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    // QF-06：与 kDetectJs 同口径——沿祖先链查 display/visibility 与
    // overflow 裁剪（fixed 定位跳过裁剪判定），被父级裁掉的按钮不点。
    var fixed = s.position === 'fixed';
    var n = el.parentElement;
    while (n) {
      var ns = window.getComputedStyle(n);
      if (ns.display === 'none' || ns.visibility === 'hidden' || ns.visibility === 'collapse') return false;
      if (!fixed) {
        var ov = ns.overflow + ' ' + ns.overflowX + ' ' + ns.overflowY;
        if (ov.indexOf('hidden') >= 0 || ov.indexOf('clip') >= 0 || ov.indexOf('scroll') >= 0 || ov.indexOf('auto') >= 0) {
          var ar = n.getBoundingClientRect();
          if (r.right <= ar.left || r.left >= ar.right || r.bottom <= ar.top || r.top >= ar.bottom) return false;
        }
      }
      n = n.parentElement;
    }
    return true;
  }
  function inSessionLayer(el) {
    var n = el;
    while (n) {
      if (n.id === 'qfFrame') return true;
      if (n.classList && n.classList.contains('qf-session-layer')) return true;
      n = n.parentElement;
    }
    return false;
  }
  // 优先：掩码「重试」按钮（data-act="retry"，网页 app.js 约 1825 行）。
  // State can change between the asynchronous detection and this invocation.
  if (document.querySelector('#qfViewer[data-qf-recovery]')) return false;
  var retry = document.querySelector('[data-act="retry"]');
  if (retry && visible(retry) && inSessionLayer(retry)) {
    retry.click();
    return true;
  }
  // 后备：会话层内文本恰好为「重试」的可见按钮。
  var btns = document.querySelectorAll('button, a, input[type="button"], input[type="submit"]');
  for (var j = 0; j < btns.length; j++) {
    var b = btns[j];
    var bt = ((b.textContent || b.value || '') + '').trim();
    if (bt.replace(/\s+/g, '') === '重试' && visible(b) && inSessionLayer(b)) { b.click(); return true; }
  }
  // 掩码里没有可点的「重试」：明确回 no-retry-button，不静默吞掉。
  return 'no-retry-button';
})()''';

/// 看护需要的页面求值能力（由 WebView 控制器实现；单元测试用假实现）。
abstract class WatchdogEvaluator {
  /// 执行检测脚本，返回 'login'|'disconnected'|'partial'|'ok'|
  /// 'connected-wait-render'|'connecting'，页面跳转中等异常情况抛错
  /// （看护按 'unknown' 处理、下一拍再看）。
  Future<String> detect();

  /// 执行点击脚本，点到返回 true。
  Future<bool> clickReconnect();
}

enum WatchdogStatus {
  /// 画布存在且有视频心跳——真正健康（video-ready，S-042）。
  ok,

  reconnecting,

  /// 已连上、画面尚未就绪（S-042：Connected 文本在、无画布；
  /// 渲染宽限期内只报此态，不报 ok，宽限期到后回调 onRenderNotReady）。
  connectedWaitRender,
}

class WatchdogCore {
  final WatchdogEvaluator evaluator;
  final Duration pollInterval;
  final int confirmScans;
  final Duration backoffStart;
  final Duration backoffMax;
  final bool Function() enabled;
  final void Function(WatchdogStatus status) onStatus;
  final void Function() onReconnectClick;
  final void Function(String message) log;

  /// 'connecting' 持续超标后回调（2.4.5 A1/B10）：原生层弹会话失败卡。
  final void Function() onConnectingStuck;

  /// 渲染宽限期（S-042：8–15 秒，默认 12 秒）：'connected-wait-render'
  /// 持续超此时限仍无画面，回调一次 [onRenderNotReady]（调用方提示
  /// “连接已建立，画面尚未就绪”＋提供重协商／重连）。
  final Duration renderGrace;

  /// 'connected-wait-render' 持续超 [renderGrace] 后回调一次。
  final void Function() onRenderNotReady;

  Timer? _timer;
  bool _stopped = false;
  bool _ticking = false;
  int _confirmCount = 0;
  Duration _backoff;
  DateTime? _nextAttemptAt;
  WatchdogStatus _status = WatchdogStatus.ok;

  /// partial 连续出现时开始计时（B10：持续 12 秒升级为 disconnected）。
  DateTime? _partialSince;

  /// connecting 持续出现时开始计时（A1：持续 25 秒升级为 stuck）。
  DateTime? _connectingSince;
  bool _stuckReported = false;

  /// connected-wait-render 持续出现时开始计时（S-042：持续超
  /// renderGrace 仍无画面 → onRenderNotReady，只报一次）。
  DateTime? _renderWaitSince;
  bool _renderNotReadyReported = false;

  WatchdogCore({
    required this.evaluator,
    this.pollInterval = const Duration(seconds: 4),
    this.confirmScans = 2,
    this.backoffStart = const Duration(seconds: 5),
    this.backoffMax = const Duration(seconds: 30),
    this.renderGrace = const Duration(seconds: 12),
    bool Function()? enabled,
    void Function(WatchdogStatus)? onStatus,
    void Function()? onReconnectClick,
    void Function(String)? log,
    void Function()? onConnectingStuck,
    void Function()? onRenderNotReady,
  })  : enabled = enabled ?? (() => true),
        onStatus = onStatus ?? ((_) {}),
        onReconnectClick = onReconnectClick ?? (() {}),
        log = log ?? ((_) {}),
        onConnectingStuck = onConnectingStuck ?? (() {}),
        onRenderNotReady = onRenderNotReady ?? (() {}),
        _backoff = backoffStart;

  bool get isReconnecting => _status == WatchdogStatus.reconnecting;

  void start() {
    if (_stopped || _timer != null) return;
    _timer = Timer(const Duration(milliseconds: 800), _tick);
  }

  void stop() {
    _stopped = true;
    _timer?.cancel();
    _timer = null;
  }

  /// 立即跑一拍（B8：回前台复核不等下一个 4 秒拍；不重置轮询定时器）。
  Future<void> tickNow() async {
    if (_stopped || _ticking) return;
    _ticking = true;
    try {
      await _tickInner();
    } finally {
      _ticking = false;
    }
  }

  void _scheduleNext() {
    if (_stopped) return;
    _timer = Timer(pollInterval, _tick);
  }

  void _setStatus(WatchdogStatus s) {
    if (_status == s) return;
    _status = s;
    onStatus(s);
  }

  Future<void> _tick() async {
    if (_stopped || _ticking) {
      _scheduleNext();
      return;
    }
    _ticking = true;
    try {
      await _tickInner();
    } finally {
      _ticking = false;
      _scheduleNext();
    }
  }

  Future<void> _verifyClickNoop() async {
    await Future<void>.delayed(const Duration(seconds: 2));
    if (_stopped) return;
    try {
      final state = await evaluator.detect().timeout(const Duration(seconds: 5));
      if (state == 'disconnected' || state == 'partial') {
        log('reconnect-click-noop');
      }
    } catch (_) {
      // 复核本身失败不记结论，下一拍继续看
    }
  }

  Future<void> _tickInner() async {
    if (!enabled()) return;
    String state;
    try {
      state = await evaluator.detect().timeout(const Duration(seconds: 5));
    } catch (_) {
      state = 'unknown'; // 页面正在跳转/重载：这一拍跳过
    }
    if (_stopped) return;
    log('detect=$state');

    // connecting 持续超 25 秒（peer-connecting 阶段超时）→ 原生失败卡。
    if (state == 'connecting') {
      _connectingSince ??= DateTime.now();
      if (!_stuckReported &&
          DateTime.now().difference(_connectingSince!) >=
              const Duration(seconds: 25)) {
        _stuckReported = true;
        log('connecting-stuck');
        onConnectingStuck();
      }
      _partialSince = null;
      _renderWaitSince = null;
      _renderNotReadyReported = false;
      return;
    }
    _connectingSince = null;
    _stuckReported = false;

    // S-042：connected-wait-render（已连上、无画布）——状态拆分：
    // 只报 connectedWaitRender，不报 ok；宽限期（默认 12 秒）内等画面，
    // 到期仍无画面回调 onRenderNotReady 一次（调用方提示＋重协商／重连）。
    if (state == 'connected-wait-render') {
      _setStatus(WatchdogStatus.connectedWaitRender);
      _renderWaitSince ??= DateTime.now();
      if (!_renderNotReadyReported &&
          DateTime.now().difference(_renderWaitSince!) >= renderGrace) {
        _renderNotReadyReported = true;
        log('render-not-ready');
        onRenderNotReady();
      }
      _partialSince = null;
      _confirmCount = 0;
      return;
    }
    _renderWaitSince = null;
    _renderNotReadyReported = false;

    // partial 连续 12 秒 → 升级为 disconnected，走同一确认流程。
    if (state == 'partial') {
      _partialSince ??= DateTime.now();
      if (DateTime.now().difference(_partialSince!) >=
          const Duration(seconds: 12)) {
        log('partial-escalated');
        state = 'disconnected';
      } else {
        _confirmCount = 0;
        return;
      }
    } else {
      _partialSince = null;
    }

    if (state == 'disconnected') {
      _confirmCount++;
      final now = DateTime.now();
      final cooledDown = _nextAttemptAt == null || !now.isBefore(_nextAttemptAt!);
      if (_confirmCount >= confirmScans && cooledDown) {
        _setStatus(WatchdogStatus.reconnecting);
        var clicked = false;
        try {
          clicked = await evaluator.clickReconnect();
        } catch (_) {
          clicked = false;
        }
        log('reconnect click -> $clicked');
        if (clicked) {
          onReconnectClick();
          // B10：点后 2 秒内复核 #deskstatus 是否离开断线态，否则记一笔
          // reconnect-click-noop（点中了按钮但会话没起来 ≠ 恢复）。
          unawaited(_verifyClickNoop());
        }
        _nextAttemptAt = DateTime.now().add(_backoff);
        _backoff = _backoff * 2 > backoffMax ? backoffMax : _backoff * 2;
        _confirmCount = 0;
      }
      return;
    }

    if (state == 'ok') {
      _confirmCount = 0;
      _backoff = backoffStart;
      _nextAttemptAt = null;
      _setStatus(WatchdogStatus.ok);
    } else {
      // login / unknown：不动作，只清确认计数，避免跨状态攒数
      _confirmCount = 0;
    }
  }
}
