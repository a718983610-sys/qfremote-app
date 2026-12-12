import 'dart:async';

/// Coordinates display preference and *visible* session notification independently.
///
/// F-06: backgrounding the app is NOT the end of the session. [noteBackgrounded]
/// only turns keep-screen-on off; the foreground-service notice of an ongoing
/// session keeps running. Only [end] (session truly over: exit / failure /
/// logout) stops the notice. [noteResumed] restores keep-screen-on and, if the
/// notice never got started (permission flow interrupted by backgrounding),
/// retries starting it. An obsolete permission response cannot start a
/// service after that lifetime has ended.
class VisibleSessionFeedback {
  VisibleSessionFeedback({
    required this.screen,
    required this.permission,
    required this.startNotice,
    required this.stopNotice,
  });
  final Future<void> Function(bool) screen;
  final Future<bool> Function() permission;
  final Future<void> Function() startNotice, stopNotice;
  bool _active = false, _screenOn = false, _notice = false;
  bool _keepScreenOn = false, _backgrounded = false, _starting = false;
  int _generation = 0;
  Future<void> _tail = Future<void>.value();

  /// 会话反馈生命周期是否进行中（切后台不结束，[end] 才结束）。
  bool get active => _active;

  /// 前台服务通知是否已起（切后台保持为真，直到 [end]）。
  bool get noticeActive => _notice;

  void setScreenPreference(bool enabled) {
    _keepScreenOn = enabled;
    _applyScreen();
  }

  void _applyScreen() {
    final on = _active && _keepScreenOn && !_backgrounded;
    if (on == _screenOn) return;
    _screenOn = on;
    unawaited(screen(on).catchError((Object _) {}));
  }

  Future<void> _queue(Future<void> Function() f) {
    final next = _tail.then((_) => f());
    return _tail = next.catchError((Object _) {});
  }

  Future<void> enter(bool keepScreenOn) async {
    _backgrounded = false;
    if (_active) {
      setScreenPreference(keepScreenOn);
      // 前台服务此前没起成（权限被拒／被切后台打断）时，重复进入
      // （videoReady、回前台）补起一次，不重复起已起的。
      await _startNoticeIfNeeded(_generation);
      return;
    }
    _active = true;
    final generation = ++_generation;
    setScreenPreference(keepScreenOn);
    await _startNoticeIfNeeded(generation);
  }

  /// F-06：切后台只灭常亮；会话与前台服务照常进行，绝不停服务。
  void noteBackgrounded() {
    _backgrounded = true;
    _applyScreen();
  }

  /// F-06：回前台恢复常亮；通知此前没起成则补起。无进行中会话时
  /// 为空操作（回前台本身不凭空起服务）。
  Future<void> noteResumed() async {
    _backgrounded = false;
    _applyScreen();
    if (_active) await _startNoticeIfNeeded(_generation);
  }

  Future<void> _startNoticeIfNeeded(int generation) async {
    if (_notice || _starting) return;
    _starting = true;
    try {
      bool granted = false;
      try {
        granted = await permission();
      } catch (_) {}
      // 切后台期间权限才回来：不在后台新起前台服务，留待回前台补起；
      // 已起的服务则不受切后台影响（F-06）。
      if (!granted || !_active || _backgrounded || generation != _generation) {
        return;
      }
      await _queue(() async {
        if (!_active || _backgrounded || generation != _generation || _notice) {
          return;
        }
        _notice = true;
        await startNotice();
      });
    } finally {
      _starting = false;
    }
  }

  /// 会话真结束（退出／失败／登出）才停前台服务；切后台不走这里。
  Future<void> end() {
    _active = false;
    _backgrounded = false;
    _keepScreenOn = false;
    ++_generation;
    _applyScreen();
    return _queue(() async {
      if (!_notice) return;
      _notice = false;
      await stopNotice();
    });
  }
}
