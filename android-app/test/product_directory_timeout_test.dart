import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/session/qf_native_product_contract.dart';
import 'package:qfremote/core/constants.dart';
import 'package:qfremote/ui/product_native_page.dart';

const firstDevice = QfrNativeDevice(
  id: 'one',
  label: '测试设备一',
  binding: 1,
  access: 1,
);
const nextDevice = QfrNativeDevice(
  id: 'two',
  label: '测试设备二',
  binding: 1,
  access: 1,
);
final asset = List.filled(64, 'a').join();
final marker = utf8.encode(
  jsonEncode({
    'schema': qfrNativeSchema,
    'capability': qfrNativeCapability,
    'gateway': 'fixture',
    'authority': 'fixture',
    'assetSha256': asset,
  }),
);

final class DirectoryPort implements QfrNativeProductPort {
  final paged = <(String, Completer<QfrNativeDirectory>, QfrNativeDirectory)>[];
  int logouts = 0;

  @override
  Future<QfrNativeMarker> probe(QfrNativeChallenge request) async =>
      QfrNativeMarker(
        origin: request.origin,
        nonce: request.nonce,
        bytes: marker,
      );

  @override
  Future<QfrNativeLogin> freshLogin(QfrNativeChallenge request) async =>
      QfrNativeLogin(
        origin: request.origin,
        nonce: request.nonce,
        gateway: 'fixture',
        authority: 'fixture',
        account: Object(),
        generation: 1,
        expiresAt: DateTime.now().add(const Duration(minutes: 2)),
      );

  @override
  Future<QfrNativeDirectory> directory(
    QfrNativeChallenge request,
    QfrNativeLogin login, {
    String? after,
  }) async {
    if (after == null) {
      return QfrNativeDirectory(
        login: login,
        nonce: request.nonce,
        devices: const [firstDevice],
        nextAfter: firstDevice.id,
      );
    }
    final pending = Completer<QfrNativeDirectory>();
    paged.add((
      after,
      pending,
      QfrNativeDirectory(
        login: login,
        nonce: request.nonce,
        devices: const [nextDevice],
      ),
    ));
    return pending.future;
  }

  @override
  void logout(QfrNativeLogin login) => logouts++;

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw StateError('Unexpected port operation');
}

Future<DirectoryPort> signIn(WidgetTester tester) async {
  final port = DirectoryPort();
  await tester.pumpWidget(
    QfrNativeProductPage(
      binding: QfrNativeProductBinding(
        origin: kServerOrigin,
        gateway: 'fixture',
        authority: 'fixture',
        webAssetSha256: asset,
        markerSha256: sha256.convert(marker).toString(),
        port: port,
      ),
    ),
  );
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
  await tester.pumpAndSettle();
  await tester.tap(find.text('重新登录以查看设备'));
  await tester.pumpAndSettle();
  expect(find.text('测试设备一'), findsOneWidget);
  return port;
}

void main() {
  testWidgets(
    'page timeout keeps the verified list and retries the same cursor',
    (tester) async {
      final port = await signIn(tester);
      await tester.tap(find.text('加载更多设备'));
      await tester.pump();
      await tester.pump(const Duration(seconds: 9));
      await tester.pumpAndSettle();
      expect(port.logouts, 0);
      expect(find.text('测试设备一'), findsOneWidget);
      expect(find.text('设备列表加载超时，可重试。'), findsOneWidget);
      await tester.tap(find.text('加载更多设备'));
      await tester.pumpAndSettle();
      expect(port.paged.map((p) => p.$1), ['one', 'one']);
      port.paged.first.$2.complete(port.paged.first.$3);
      await tester.pumpAndSettle();
      expect(find.text('测试设备二'), findsNothing);
      port.paged.last.$2.complete(port.paged.last.$3);
      await tester.pumpAndSettle();
      expect(find.text('测试设备二'), findsOneWidget);
      expect(find.text('设备列表加载超时，可重试。'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'an interrupted background page can be retried without accepting stale results',
    (tester) async {
      final port = await signIn(tester);
      await tester.tap(find.text('加载更多设备'));
      await tester.pump();
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pump();
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      port.paged.first.$2.complete(port.paged.first.$3);
      await tester.pumpAndSettle();
      expect(find.text('测试设备二'), findsNothing);
      expect(find.text('测试设备一'), findsOneWidget);
      await tester.tap(find.text('加载更多设备'));
      await tester.pump();
      port.paged.last.$2.complete(port.paged.last.$3);
      await tester.pumpAndSettle();
      expect(find.text('测试设备二'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('a directory account rejection still clears the whole list', (
    tester,
  ) async {
    final port = await signIn(tester);
    await tester.tap(find.text('加载更多设备'));
    await tester.pump();
    port.paged.last.$2.completeError(StateError('No active login'));
    await tester.pumpAndSettle();
    expect(port.logouts, 1);
    expect(find.text('测试设备一'), findsNothing);
    expect(find.text('重新登录以查看设备'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
