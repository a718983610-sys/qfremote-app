import 'dart:async';

/// Errors belong to the caller. They must not poison later writes or logout.
class AuthOperations {
  Future<void> _tail = Future<void>.value();

  Future<T> run<T>(Future<T> Function() work) {
    final result = _tail.then((_) => work());
    _tail = result.then<void>((_) {}, onError: (Object _) {});
    return result;
  }
}

/// Menu, page and expiry notifications can refer to the same logout.
/// Install the task before invalidating the account (which can be reentrant).
class LogoutTask {
  Future<void>? _task;
  bool _busy = false;
  bool get busy => _busy;
  bool get started => _task != null;

  Future<void> run(Future<void> Function() clear) {
    final existing = _task;
    if (existing != null) return existing;
    final done = Completer<void>();
    _task = done.future;
    _busy = true;
    Future<void>.sync(clear).then(
      (_) {
        _busy = false;
        done.complete();
      },
      onError: (Object error, StackTrace trace) {
        _busy = false;
        _task = null;
        done.completeError(error, trace);
      },
    );
    return done.future;
  }

  void signedIn() {
    if (_busy) throw StateError('Logout still in progress');
    _task = null;
  }
}
