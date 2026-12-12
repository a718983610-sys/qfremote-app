import 'dart:async';

/// Coordinates display preference and *visible* session notification independently.
/// Callers end the lifecycle on leaving the app/session. An obsolete permission
/// response cannot start a service after that lifetime has ended.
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
  int _generation = 0;
  Future<void> _tail = Future<void>.value();

  void setScreenPreference(bool enabled) {
    final on = _active && enabled;
    if (on == _screenOn) return;
    _screenOn = on;
    unawaited(screen(on).catchError((Object _) {}));
  }

  Future<void> _queue(Future<void> Function() f) {
    final next = _tail.then((_) => f());
    return _tail = next.catchError((Object _) {});
  }

  Future<void> enter(bool keepScreenOn) async {
    if (_active) {
      setScreenPreference(keepScreenOn);
      return;
    }
    _active = true;
    final generation = ++_generation;
    setScreenPreference(keepScreenOn);
    bool granted = false;
    try {
      granted = await permission();
    } catch (_) {}
    if (!granted || !_active || generation != _generation) return;
    await _queue(() async {
      if (!_active || generation != _generation) return;
      _notice = true;
      await startNotice();
    });
  }

  Future<void> end() {
    _active = false;
    ++_generation;
    setScreenPreference(false);
    return _queue(() async {
      if (!_notice) return;
      _notice = false;
      await stopNotice();
    });
  }
}
