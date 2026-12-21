import 'dart:async';
import 'dart:convert';
import 'dart:io' show SocketException;
import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/session/qf_native_product_contract.dart';
import 'package:qfremote/core/constants.dart';
import 'package:qfremote/ui/product_native_page.dart';

final class ProbePort implements QfrNativeProductPort {
  final requests = <QfrNativeChallenge>[];
  final results = <Completer<QfrNativeMarker>>[];
  int signIns = 0;
  @override
  Future<QfrNativeMarker> probe(QfrNativeChallenge challenge) {
    requests.add(challenge);
    final result = Completer<QfrNativeMarker>();
    results.add(result);
    return result.future;
  }

  @override
  Future<QfrNativeLogin> freshLogin(QfrNativeChallenge challenge) async {
    signIns++;
    throw StateError('Login is outside this local widget test');
  }

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw StateError('Unexpected port call');
}

void main() {
  testWidgets(
    'unavailable, incorrect and valid gateway are handled separately',
    (tester) async {
      final port = ProbePort();
      final asset = List.filled(64, 'a').join();
      final bytes = utf8.encode(
        jsonEncode({
          'schema': qfrNativeSchema,
          'capability': qfrNativeCapability,
          'gateway': 'lab-gateway',
          'authority': 'lab-authority',
          'assetSha256': asset,
        }),
      );
      final binding = QfrNativeProductBinding(
        origin: kServerOrigin,
        gateway: 'lab-gateway',
        authority: 'lab-authority',
        webAssetSha256: asset,
        markerSha256: sha256.convert(bytes).toString(),
        port: port,
      );
      await tester.pumpWidget(QfrNativeProductPage(binding: binding));
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(port.requests, hasLength(1));
      expect(find.text('正在核对只读网关'), findsOneWidget);
      port.results[0].completeError(StateError('Fixture unavailable'));
      await tester.pumpAndSettle();
      final retry = find.text('重新核对网关');
      final signIn = find.text('重新登录以查看设备');
      expect(retry, findsOneWidget);
      expect(signIn, findsNothing);
      expect(find.text('连接服务暂时无法核对。未建立连接，请稍后再试。'), findsOneWidget);
      expect(find.textContaining('Fixture unavailable'), findsNothing);
      await tester.tap(retry);
      await tester.pumpAndSettle();
      expect(port.requests, hasLength(2));
      expect(port.requests[1].nonce, isNot(port.requests[0].nonce));
      expect(find.text('正在核对只读网关'), findsOneWidget);
      expect(retry, findsNothing);
      expect(signIn, findsNothing);
      port.results[1].complete(
        QfrNativeMarker(
          origin: kServerOrigin,
          nonce: port.requests[1].nonce,
          bytes: [1, 2, 3],
        ),
      );
      await tester.pumpAndSettle();
      expect(retry, findsOneWidget);
      expect(signIn, findsNothing);
      final invalid = find.text('未能验证连接服务的来源。请确认使用官方版本，再重新核对。');
      expect(invalid, findsOneWidget);
      await tester.tap(retry);
      await tester.pumpAndSettle();
      expect(invalid, findsNothing);
      expect(port.requests, hasLength(3));
      await tester.pump(const Duration(seconds: 9));
      await tester.pumpAndSettle();
      final timeout = find.text('核对连接服务超时。请检查网络后重试。');
      expect(timeout, findsOneWidget);
      expect(signIn, findsNothing);
      port.results[2].complete(
        QfrNativeMarker(origin: kServerOrigin, nonce: port.requests[2].nonce, bytes: bytes),
      );
      await tester.pumpAndSettle();
      expect(timeout, findsOneWidget);
      expect(signIn, findsNothing);
      await tester.tap(retry);
      await tester.pumpAndSettle();
      expect(port.requests, hasLength(4));
      port.results[3].completeError(const SocketException('local fixture network'));
      await tester.pumpAndSettle();
      expect(find.text('暂时连不上连接服务。请检查网络后重试。'), findsOneWidget);
      expect(signIn, findsNothing);
      await tester.tap(retry);
      await tester.pumpAndSettle();
      expect(port.requests, hasLength(5));
      port.results[4].complete(
        QfrNativeMarker(
          origin: kServerOrigin,
          nonce: port.requests[4].nonce,
          bytes: bytes,
        ),
      );
      await tester.pumpAndSettle();
      expect(signIn, findsOneWidget);
      expect(port.signIns, 0);
      expect(
        find.byKey(const ValueKey('qfr-native-first-frame')),
        findsNothing,
      );
    },
  );
  testWidgets('stop and background retire a pending gateway check', (tester) async {
    final port = ProbePort();
    final asset = List.filled(64, 'a').join();
    final bytes = utf8.encode(jsonEncode({
      'schema': qfrNativeSchema,
      'capability': qfrNativeCapability,
      'gateway': 'lab-gateway',
      'authority': 'lab-authority',
      'assetSha256': asset,
    }));
    await tester.pumpWidget(QfrNativeProductPage(binding: QfrNativeProductBinding(
      origin: kServerOrigin,
      gateway: 'lab-gateway',
      authority: 'lab-authority',
      webAssetSha256: asset,
      markerSha256: sha256.convert(bytes).toString(),
      port: port,
    )));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    await tester.tap(find.text('停止等待网关核对'));
    await tester.pumpAndSettle();
    final retry = find.text('重新核对网关');
    final login = find.text('重新登录以查看设备');
    expect(retry, findsOneWidget);
    expect(port.requests, hasLength(1));
    await tester.tap(retry);
    await tester.pumpAndSettle();
    expect(port.requests, hasLength(2));
    port.results[0].complete(QfrNativeMarker(
      origin: kServerOrigin, nonce: port.requests[0].nonce, bytes: bytes,
    ));
    await tester.pumpAndSettle();
    expect(login, findsNothing);
    expect(find.text('正在核对只读网关'), findsOneWidget);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    port.results[1].completeError(const SocketException('retired fixture'));
    await tester.pumpAndSettle();
    expect(find.text('网关核对已中断。请手动重新核对。'), findsOneWidget);
    expect(port.requests, hasLength(2));
    await tester.tap(retry);
    await tester.pumpAndSettle();
    expect(port.requests, hasLength(3));
    port.results[2].complete(QfrNativeMarker(
      origin: kServerOrigin, nonce: port.requests[2].nonce, bytes: bytes,
    ));
    await tester.pumpAndSettle();
    expect(login, findsOneWidget);
    expect(port.signIns, 0);
  });

  testWidgets(
    'unconfigured product stays closed without sending even a probe',
    (tester) async {
      final port = ProbePort();
      await tester.pumpWidget(
        QfrNativeProductPage(
          binding: QfrNativeProductBinding(
            origin: kServerOrigin,
            gateway: '',
            authority: '',
            webAssetSha256: '',
            markerSha256: '',
            port: port,
          ),
        ),
      );
      expect(port.requests, isEmpty);
      expect(find.text('重新核对网关'), findsNothing);
      expect(find.text('重新登录以查看设备'), findsNothing);
    },
  );
}
