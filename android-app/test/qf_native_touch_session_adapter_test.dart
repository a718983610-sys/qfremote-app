// Candidate unit test for qf_native_touch_session_adapter.dart.
// NOT RUN in round7: this machine has no Flutter/Dart (registered in
// REPORT.md). Run before merge:
//   flutter test test/qf_native_touch_session_adapter_test.dart
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/session/qf_native_product_contract.dart';
import 'package:qfremote/app/session/qf_native_touch_port.dart';
import 'package:qfremote/app/session/qf_native_touch_session_adapter.dart';
import 'package:qfremote/core/constants.dart';

final class _FakePort implements QfrNativeProductPort {
  @override
  Future<QfrNativeMarker> probe(QfrNativeChallenge challenge) =>
      throw UnimplementedError();
  @override
  Future<QfrNativeLogin> freshLogin(QfrNativeChallenge challenge) =>
      throw UnimplementedError();
  @override
  Future<QfrNativeDirectory> directory(
    QfrNativeChallenge challenge,
    QfrNativeLogin signedIn, {
    String? after,
  }) =>
      throw UnimplementedError();
  @override
  Future<QfrNativeLease> open(QfrNativeOpen request) =>
      throw UnimplementedError();
  @override
  void stop(QfrNativeOpen active, {required bool preserveContinuity}) {}
  @override
  void logout(QfrNativeLogin login) {}
}

void main() {
  final account = Object();
  final binding = QfrNativeProductBinding(
    origin: kServerOrigin,
    gateway: 'gw-1',
    authority: 'auth-1',
    webAssetSha256: 'a' * 64,
    markerSha256: 'b' * 64,
    port: _FakePort(),
  );
  QfrNativeOpen open() => QfrNativeOpen(
        challenge: binding.challenge(),
        login: QfrNativeLogin(
          origin: kServerOrigin,
          gateway: 'gw-1',
          authority: 'auth-1',
          nonce: 'c' * 64,
          account: account,
          generation: 1,
          expiresAt: DateTime.now().add(const Duration(minutes: 5)),
        ),
        device: const QfrNativeDevice(
          id: 'dev-1',
          label: 'PC',
          binding: 2,
          access: 3,
        ),
      );

  Map<String, dynamic> granted({String revision = '1.2.3.4'}) => {
        'ok': true,
        'binding': {
          'account': 'acct-1',
          'device': 'dev-1',
          'session': 'sess-1',
          'revision': revision,
        },
        'grantedScopes': ['input'],
        'expiresAtMs': DateTime.now()
            .add(const Duration(seconds: 60))
            .millisecondsSinceEpoch,
      };

  test('attach registers after consent; detach unregisters and closes',
      () async {
    final registry = QfrTouchSessionRegistry();
    final adapter = QfrTouchSessionAdapter(registry);
    final calls = <String>[];
    final request = open();
    final ok = await adapter.attach(
      request,
      expectedRevision: '1.2.3.4',
      executor: (path, body) async {
        calls.add(path);
        return path.endsWith('/open') ? granted() : {'ok': true};
      },
    );
    expect(ok, isTrue);
    expect(adapter.attached, isTrue);
    final bound = registry.bind(request);
    expect(bound, isNotNull);
    expect(bound!.port.permits('input', bound.scope), isTrue);
    expect(
      bound.port.permits('clipboard:read-host', bound.scope),
      isFalse,
    );
    adapter.detach(request);
    expect(adapter.attached, isFalse);
    expect(registry.bind(request), isNull);
    await Future<void>.delayed(Duration.zero);
    expect(calls.last, endsWith('/close'));
  });

  test('denied consent registers nothing', () async {
    final registry = QfrTouchSessionRegistry();
    final adapter = QfrTouchSessionAdapter(registry);
    final request = open();
    final ok = await adapter.attach(
      request,
      expectedRevision: '1.2.3.4',
      executor: (path, body) async => throw const FormatException('403'),
    );
    expect(ok, isFalse);
    expect(registry.bind(request), isNull);
  });

  test('revision mismatch closes server session, registers nothing',
      () async {
    final registry = QfrTouchSessionRegistry();
    final adapter = QfrTouchSessionAdapter(registry);
    final calls = <String>[];
    final request = open();
    final ok = await adapter.attach(
      request,
      expectedRevision: '1.2.3.4',
      executor: (path, body) async {
        calls.add(path);
        return path.endsWith('/open')
            ? granted(revision: '9.9.9.9')
            : {'ok': true};
      },
    );
    expect(ok, isFalse);
    expect(registry.bind(request), isNull);
    await Future<void>.delayed(Duration.zero);
    expect(calls.last, endsWith('/close'));
  });

  test('detach during host prompt: late consent never registers', () async {
    final registry = QfrTouchSessionRegistry();
    final adapter = QfrTouchSessionAdapter(registry);
    final calls = <String>[];
    final gate = Completer<Map<String, dynamic>>();
    final request = open();
    final pending = adapter.attach(
      request,
      expectedRevision: '1.2.3.4',
      executor: (path, body) {
        calls.add(path);
        return path.endsWith('/open') ? gate.future : Future.value({'ok': true});
      },
    );
    adapter.detach(request);
    gate.complete(granted());
    expect(await pending, isFalse);
    expect(registry.bind(request), isNull);
    await Future<void>.delayed(Duration.zero);
    expect(calls.last, endsWith('/close'));
  });
}
