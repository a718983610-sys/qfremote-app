import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/session/qf_native_touch5.dart';

final class Port implements QfrTouchRevocationPort {
  late void Function(QfrTouchScope) emit;
  int detached = 0;
  @override
  bool permits(String permission, QfrTouchScope scope) => false;
  @override
  Future<String> begin(QfrTouchAction action, QfrTouchScope scope) async =>
      throw StateError('unexpected operation');
  @override
  Future<QfrTouchReceipt> finish(
    String id,
    QfrTouchAction action,
    QfrTouchScope scope,
    Map<String, Object> payload,
  ) async => throw StateError('unexpected operation');
  @override
  void Function()? watchRevocation(
    QfrTouchScope scope,
    void Function(QfrTouchScope) listener,
  ) {
    emit = listener;
    return () => detached++;
  }
}

void main() {
  test('only the exact authenticated grant retires the view once', () {
    final port = Port();
    final acct = Object();
    QfrTouchScope scope(Object who, int revision) => (
      account: who,
      generation: 4,
      device: 'qf-lab',
      binding: revision,
      access: 3,
      session: 'lab-session',
    );
    var retired = 0;
    final stop = watchQfrTouchRevocation(port, scope(acct, 1), () => retired++);
    expect(stop, isNotNull);
    port.emit(scope(Object(), 1));
    port.emit(scope(acct, 2));
    expect(retired, 0);
    port.emit(scope(acct, 1));
    port.emit(scope(acct, 1));
    stop!.call();
    expect(retired, 1);
    expect(port.detached, 1);
  });
}
