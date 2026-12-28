import 'dart:async';
import 'dart:convert';

enum QfrTouchAction { tap, key, copy, paste, doubleTap, right, scroll, move, click, doubleClick, rightClick, leftDown, leftUp }

typedef QfrTouchScope = ({
  Object account,
  int generation,
  String device,
  int binding,
  int access,
  String session,
});

typedef QfrTouchReceipt = ({
  QfrTouchScope scope,
  String id,
  QfrTouchAction action,
  bool applied,
  bool editable,
  String? text,
});

/// Supplied only by trusted app composition, never by the readonly stream.
/// The implementation must authenticate the receipt at the gateway boundary.
abstract interface class QfrTouchPort {
  bool permits(String permission, QfrTouchScope scope);
  Future<String> begin(QfrTouchAction action, QfrTouchScope scope);
  Future<QfrTouchReceipt> finish(
    String id,
    QfrTouchAction action,
    QfrTouchScope scope,
    Map<String, Object> payload,
  );
}

/// Installed only by the authenticated input adapter, not by a view lease.
abstract interface class QfrTouchRevocationPort implements QfrTouchPort {
  void Function()? watchRevocation(
    QfrTouchScope scope,
    void Function(QfrTouchScope) listener,
  );
}

void Function()? watchQfrTouchRevocation(
  QfrTouchPort port,
  QfrTouchScope scope,
  void Function() retire,
) {
  if (port is! QfrTouchRevocationPort) return null;
  var live = true;
  void Function()? detach;
  void stop() {
    live = false;
    final cancel = detach;
    detach = null;
    try {
      cancel?.call();
    } catch (_) {}
  }

  try {
    final cancel = port.watchRevocation(scope, (incoming) {
      if (!live ||
          !identical(incoming.account, scope.account) ||
          incoming.generation != scope.generation ||
          incoming.device != scope.device ||
          incoming.binding != scope.binding ||
          incoming.access != scope.access ||
          incoming.session != scope.session) {
        return;
      }
      stop();
      retire();
    });
    if (cancel == null) {
      stop();
      return null;
    }
    detach = cancel;
    if (!live) {
      stop();
      return null;
    }
    return stop;
  } catch (_) {
    stop();
    return null;
  }
}

final _operationId = RegExp(r'^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$');

final class QfrTouchGate {
  QfrTouchGate(this.scope, this.port, this.alive);
  final QfrTouchScope scope;
  final QfrTouchPort port;
  final bool Function() alive;
  final Set<String> _used = {};
  Completer<void>? _busy;
  bool _mayHoldLeft = false;
  bool _releasePending = false;

  // A gesture subscribes at most once and rechecks permission when woken.
  // A null value means there is no in-flight operation to wait for.
  Future<void>? get pendingOperation => _busy?.future;

  // Cancellation may race an unconfirmed press or a move. Schedule one
  // best-effort release on this same gate, ahead of new motion. Never retry
  // the original press and never send through another authorization scope.
  void releasePointer() {
    if (!_mayHoldLeft) return;
    if (!available(QfrTouchAction.leftUp)) {
      _mayHoldLeft = false;
      _releasePending = false;
      return;
    }
    if (_busy != null) {
      _releasePending = true;
      return;
    }
    unawaited(send(QfrTouchAction.leftUp, {}));
  }

  bool available(QfrTouchAction action) {
    final String permission = switch (action) {
      QfrTouchAction.copy => 'clipboard:read-host',
      QfrTouchAction.paste => 'clipboard:write-host',
      _ => 'input',
    };
    try {
      return scope.session.isNotEmpty &&
          scope.session.length <= 256 &&
          alive() &&
          port.permits(permission, scope);
    } catch (_) {
      return false;
    }
  }

  bool canStart(QfrTouchAction action) {
    if (_busy != null || !available(action)) return false;
    if (action == QfrTouchAction.leftDown && _mayHoldLeft) return false;
    // Preserve one operation ID for releasing a drag at the session limit.
    final reserve = action == QfrTouchAction.leftDown ||
        (_mayHoldLeft && action != QfrTouchAction.leftUp);
    return _used.length < (reserve ? 4095 : 4096);
  }

  Future<QfrTouchReceipt?> send(
    QfrTouchAction action,
    Map<String, Object> payload, {
    bool Function()? stillCurrent,
  }) async {
    if (!canStart(action)) return null;
    final value = payload['text'];
    if (value != null &&
        (value is! String ||
            value.length > 65536 ||
            utf8.encode(value).length > 65536)) {
      return null;
    }
    const timeout = Duration(seconds: 4);
    final clock = Stopwatch()..start();
    final operation = _busy = Completer<void>();
    if (action == QfrTouchAction.leftUp) _mayHoldLeft = false;
    try {
      final id = await port.begin(action, scope).timeout(timeout);
      final remaining = timeout - clock.elapsed;
      if (remaining <= Duration.zero ||
          !available(action) ||
          id.length != 36 ||
          !_operationId.hasMatch(id) ||
          !_used.add(id) ||
          (stillCurrent != null && !stillCurrent())) {
        return null;
      }
      if (action == QfrTouchAction.leftDown) _mayHoldLeft = true;
      final receipt = await port
          .finish(id, action, scope, Map.unmodifiable(payload))
          .timeout(remaining);
      final s = receipt.scope;
      final text = receipt.text;
      if (clock.elapsed >= timeout ||
          !available(action) ||
          !identical(s.account, scope.account) ||
          s.generation != scope.generation ||
          s.device != scope.device ||
          s.binding != scope.binding ||
          s.access != scope.access ||
          s.session != scope.session ||
          receipt.id != id ||
          receipt.action != action ||
          !receipt.applied ||
          (text != null &&
              (text.length > 65536 || utf8.encode(text).length > 65536))) {
        return null;
      }
      return receipt;
    } catch (_) {
      return null;
    } finally {
      _busy = null;
      if (_releasePending) {
        _releasePending = false;
        releasePointer();
      }
      operation.complete();
    }
  }
}
