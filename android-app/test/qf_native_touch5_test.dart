import 'package:flutter_test/flutter_test.dart';

import 'package:qfremote/app/session/qf_native_touch5.dart';

const id = '12345678-1234-1234-1234-123456789abc';
final scope = (
  account: Object(),
  generation: 1,
  device: 'dev',
  binding: 2,
  access: 3,
  session: 'session',
);

final class Port implements QfrTouchPort {
  bool active = true;
  bool Function(String) allows = (_) => true;
  QfrTouchScope? wrong;
  int finishes = 0;
  void Function()? during;
  final scopes = <String>[];
  @override
  bool permits(String permission, QfrTouchScope scope) {
    scopes.add(permission);
    return active && allows(permission);
  }

  @override
  Future<String> begin(QfrTouchAction action, QfrTouchScope scope) async => id;
  @override
  Future<QfrTouchReceipt> finish(
    String id,
    QfrTouchAction action,
    QfrTouchScope scope,
    Map<String, Object> payload,
  ) async {
    finishes++;
    during?.call();
    return (
      scope: wrong ?? scope,
      id: id,
      action: action,
      applied: true,
      editable: true,
      text: action == QfrTouchAction.copy ? 'copy' : null,
    );
  }
}

void main() {
  test('a retired gesture cannot reach finish after begin resolves', () async {
    final p = Port();
    final gate = QfrTouchGate(scope, p, () => true);
    var active = true;
    final pending = gate.send(
      QfrTouchAction.leftDown,
      {},
      stillCurrent: () => active,
    );
    active = false;
    expect(await pending, isNull);
    expect(p.finishes, 0);
    expect(gate.pendingOperation, isNull);
    gate.releasePointer();
    expect(gate.pendingOperation, isNull);
  });
  test('receipt accepted once for active matching scope', () async {
    final p = Port();
    final c = QfrTouchGate(scope, p, () => true);
    expect((await c.send(QfrTouchAction.tap, {}))?.editable, true);
    expect(await c.send(QfrTouchAction.tap, {}), isNull);
    expect(p.finishes, 1);
  });
  test(
    'wrong binding, lost foreground and revoke reject stale results',
    () async {
      final p = Port()
        ..wrong = (
          account: scope.account,
          generation: 1,
          device: 'other',
          binding: 2,
          access: 3,
          session: 'session',
        );
      expect(
        await QfrTouchGate(scope, p, () => true).send(QfrTouchAction.tap, {}),
        isNull,
      );
      var alive = true;
      p.wrong = null;
      p.during = () => alive = false;
      expect(
        await QfrTouchGate(scope, p, () => alive).send(QfrTouchAction.tap, {}),
        isNull,
      );
      p.during = () => p.active = false;
      expect(
        await QfrTouchGate(scope, p, () => true).send(QfrTouchAction.tap, {}),
        isNull,
      );
    },
  );
  test('distinct clipboard permission and bounded text', () async {
    final p = Port()..allows = (x) => x == 'clipboard:read-host';
    final c = QfrTouchGate(scope, p, () => true);
    expect(await c.send(QfrTouchAction.paste, {'text': 'x'}), isNull);
    expect((await c.send(QfrTouchAction.copy, {}))?.text, 'copy');
    expect(
      p.scopes,
      containsAll(['clipboard:read-host', 'clipboard:write-host']),
    );
    final q = Port();
    expect(
      await QfrTouchGate(
        scope,
        q,
        () => true,
      ).send(QfrTouchAction.key, {'text': '界' * 40000}),
      isNull,
    );
    expect(q.finishes, 0);
  });
}
