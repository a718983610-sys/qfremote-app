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

/// Production composition only. Direct [QfrTouchGate] construction stays
/// available for unit tests. Release builds refuse fixture and test sessions.
QfrTouchGate? bindProductionTouch({
  required bool releaseBuild,
  required QfrTouchScope scope,
  required QfrTouchPort port,
  required bool Function() alive,
}) {
  if (!releaseBuild) return null;
  final session = scope.session;
  if (session.isEmpty || session.length > 256) return null;
  if (session.startsWith('fixture-') || session.startsWith('test-')) return null;
  return QfrTouchGate(scope, port, alive);
}

({bool ok, String kind, bool fullScreen}) qfrFullScreenTouchpad({
  required double x,
  required double y,
  required double w,
  required double h,
  int pointers = 1,
}) {
  if (w <= 0 || h <= 0 || x < 0 || y < 0 || x > w || y > h) {
    return (ok: false, kind: 'reject', fullScreen: false);
  }
  return (
    ok: true,
    kind: pointers >= 2 ? 'scroll' : 'move',
    fullScreen: true,
  );
}

final class QfrTouchGate {
  QfrTouchGate(this.scope, this.port, this.alive);
  final QfrTouchScope scope;
  final QfrTouchPort port;
  final bool Function() alive;
  final Set<String> _used = {};
  bool _busy = false;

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

  bool canStart(QfrTouchAction action) =>
      !_busy && _used.length < 4096 && available(action);

  Future<QfrTouchReceipt?> send(
    QfrTouchAction action,
    Map<String, Object> payload,
  ) async {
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
    _busy = true;
    try {
      final id = await port.begin(action, scope).timeout(timeout);
      final remaining = timeout - clock.elapsed;
      if (remaining <= Duration.zero ||
          !available(action) ||
          id.length != 36 ||
          !_operationId.hasMatch(id) ||
          !_used.add(id)) {
        return null;
      }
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
      _busy = false;
    }
  }
}
