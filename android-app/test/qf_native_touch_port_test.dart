// Candidate widget/unit test for qf_native_touch_port.dart.
// NOT RUN in round6: this machine has no Flutter/Dart (registered in
// REPORT.md). Run before merge: flutter test test/qf_native_touch_port_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/session/qf_native_touch5.dart';
import 'package:qfremote/app/session/qf_native_touch_port.dart';

void main() {
  final account = Object();
  QfrTouchSessionRegistration reg(
    Future<Map<String, dynamic>> Function(String, Map<String, Object?>) t, {
    Set<String> scopes = const {'input', 'clipboard:read-host'},
  }) =>
      QfrTouchSessionRegistration(
        account: account,
        generation: 1,
        device: 'dev-1',
        binding: 2,
        access: 3,
        session: 'sess-1',
        revision: 'rev-1',
        grantedScopes: scopes,
        expiresAt: DateTime.now().add(const Duration(minutes: 2)),
        transport: t,
      );

  test('begin/finish round trip with exact receipt echo', () async {
    final port = QfrHttpTouchPort(reg((op, body) async {
      if (op == 'begin') {
        return {'ok': true, 'id': '12345678-1234-1234-1234-123456789abc',
          'action': body['action']};
      }
      return {'ok': true, 'receipt': {
        'account': 'acct', 'device': 'dev-1', 'session': 'sess-1',
        'revision': 'rev-1', 'id': body['id'], 'action': body['action'],
        'applied': true, 'editable': true, 'text': null}};
    }));
    final scope = (
      account: account, generation: 1, device: 'dev-1',
      binding: 2, access: 3, session: 'sess-1');
    expect(port.permits('input', scope), isTrue);
    expect(port.permits('clipboard:write-host', scope), isFalse);
    final gate = QfrTouchGate(scope, port, () => true);
    final receipt = await gate.send(QfrTouchAction.tap, {'x': 0.5, 'y': 0.5});
    expect(receipt?.applied, isTrue);
    expect(receipt?.editable, isTrue);
  });

  test('mismatched receipt echo is rejected, never fabricated', () async {
    final port = QfrHttpTouchPort(reg((op, body) async {
      if (op == 'begin') {
        return {'ok': true, 'id': '12345678-1234-1234-1234-123456789abc',
          'action': body['action']};
      }
      return {'ok': true, 'receipt': {
        'account': 'acct', 'device': 'other', 'session': 'sess-1',
        'revision': 'rev-1', 'id': body['id'], 'action': body['action'],
        'applied': true, 'editable': false, 'text': null}};
    }));
    final scope = (
      account: account, generation: 1, device: 'dev-1',
      binding: 2, access: 3, session: 'sess-1');
    final gate = QfrTouchGate(scope, port, () => true);
    expect(await gate.send(QfrTouchAction.tap, {'x': 0.5, 'y': 0.5}), isNull);
  });

  test('empty registry binds nothing (read-only surface)', () {
    // bind() needs a QfrNativeOpen; covered by surface scope tests once the
    // composition patch lands. Here: unregistered scope cannot permit.
    final port = QfrHttpTouchPort(reg((_, __) async => {'ok': false},
        scopes: const {}));
    final scope = (
      account: account, generation: 1, device: 'dev-1',
      binding: 2, access: 3, session: 'sess-1');
    expect(port.permits('input', scope), isFalse);
  });
}
