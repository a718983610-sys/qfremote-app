import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/session/qf_native_product_contract.dart';
import 'package:qfremote/core/constants.dart';
import 'package:qfremote/ui/product_native_page.dart';
import 'package:qfremote/ui/product_session_unavailable.dart';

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
  List<QfrNativeDevice> firstDevices = const [firstDevice];
  List<QfrNativeDevice> continuationDevices = const [nextDevice];
  int logouts = 0;
  int logins = 0;
  int opens = 0;
  int stops = 0;
  Object? openError;
  bool emptyView = false;
  Object? continuity;
  final requests = <QfrNativeOpen>[];
  final preserves = <bool>[];
  StreamController<List<int>>? emptyFrames;
  Completer<QfrNativeLease>? holdOpen;
  Completer<QfrNativeDirectory>? holdFirstPage;
  QfrNativeDirectory? heldFirstResult;
  Completer<void>? holdLogin;

  @override
  Future<QfrNativeMarker> probe(QfrNativeChallenge request) async =>
      QfrNativeMarker(
        origin: request.origin,
        nonce: request.nonce,
        bytes: marker,
      );

  @override
  Future<QfrNativeLogin> freshLogin(QfrNativeChallenge request) async {
    logins++;
    final held = holdLogin;
    holdLogin = null;
    if (held != null) await held.future;
    return QfrNativeLogin(
      origin: request.origin,
      nonce: request.nonce,
      gateway: 'fixture',
      authority: 'fixture',
      account: Object(),
      generation: 1,
      expiresAt: DateTime.now().add(const Duration(minutes: 2)),
    );
  }

  @override
  Future<QfrNativeDirectory> directory(
    QfrNativeChallenge request,
    QfrNativeLogin login, {
    String? after,
  }) async {
    if (after == null) {
      final held = holdFirstPage;
      holdFirstPage = null;
      final result = QfrNativeDirectory(
        login: login,
        nonce: request.nonce,
        devices: firstDevices,
        nextAfter: firstDevices.isEmpty ? null : firstDevices.last.id,
      );
      if (held == null) return result;
      heldFirstResult = result;
      return held.future;
    }
    final pending = Completer<QfrNativeDirectory>();
    paged.add((
      after,
      pending,
      QfrNativeDirectory(
        login: login,
        nonce: request.nonce,
        devices: continuationDevices,
      ),
    ));
    return pending.future;
  }

  @override
  Future<QfrNativeLease> open(QfrNativeOpen request) async {
    opens++;
    requests.add(request);
    final held = holdOpen;
    holdOpen = null;
    if (held != null) return held.future;
    if (emptyView) {
      final stream = emptyFrames = StreamController<List<int>>(sync: true);
      return QfrNativeLease(
        login: request.login,
        nonce: request.challenge.nonce,
        device: request.device,
        origin: request.challenge.origin,
        mime: qfrNativeFrameMime,
        bytes: stream.stream,
        continuity: continuity,
      );
    }
    throw openError ?? StateError('Unexpected open in directory fixture');
  }

  @override
  void stop(QfrNativeOpen active, {required bool preserveContinuity}) {
    if (continuity == null) expect(preserveContinuity, isFalse);
    preserves.add(preserveContinuity);
    stops++;
  }

  @override
  void logout(QfrNativeLogin login) => logouts++;

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw StateError('Unexpected port operation');
}

Future<DirectoryPort> signIn(
  WidgetTester tester, {
  DirectoryPort? fixture,
  bool expectDevices = true,
}) async {
  final port = fixture ?? DirectoryPort();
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
  if (expectDevices) expect(find.text('测试设备一'), findsOneWidget);
  return port;
}

/// Scroll the directory ListView until [finder] is hit-testable, the way a
/// large-text user reaches off-screen rows. Pass skipOffstage:false finders
/// so built-but-off-screen rows can be located for scrolling.
Future<void> reveal(WidgetTester tester, Finder finder,
    {double delta = 160}) async {
  if (finder.hitTestable().evaluate().isNotEmpty) return;
  final scrollable = find
      .descendant(of: find.byType(ListView), matching: find.byType(Scrollable))
      .first;
  await tester.scrollUntilVisible(finder, delta, scrollable: scrollable);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('expired login clears directory and allows only a manual sign-in', (
    tester,
  ) async {
    final port = await signIn(tester);
    await tester.pump(const Duration(minutes: 2, seconds: 1));
    await tester.pumpAndSettle();
    expect(find.text('测试设备一'), findsNothing);
    expect(find.textContaining('登录状态已失效'), findsOneWidget);
    expect(port.logouts, 1);
    expect(port.logins, 1);
    expect(port.opens, 0);
    final retry = find.widgetWithText(FilledButton, '重新登录以查看设备');
    await tester.ensureVisible(retry);
    await tester.tap(retry);
    await tester.pumpAndSettle();
    expect(find.text('测试设备一'), findsOneWidget);
    expect(port.logins, 2);
    expect(port.opens, 0);
    await tester.pumpWidget(const SizedBox.shrink());
  });


  for (final size in [const Size(320, 400), const Size(568, 240)]) {
    testWidgets(
      'verified empty directory keeps return action reachable at ${size.width}x${size.height} 200%',
      (tester) async {
        tester.view.physicalSize = size;
        tester.view.devicePixelRatio = 1;
        tester.platformDispatcher.textScaleFactorTestValue = 2;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        final port = DirectoryPort()..firstDevices = const [];
        await signIn(tester, fixture: port, expectDevices: false);
        expect(find.text('暂无可查看设备'), findsOneWidget);
        expect(find.textContaining('电脑端完成设备登记'), findsOneWidget);
        final action = find.widgetWithText(OutlinedButton, '退出并返回登录',
            skipOffstage: false);
        expect(action, findsOneWidget);
        await reveal(tester, action);
        final rect = tester.getRect(action);
        expect(rect.height, greaterThanOrEqualTo(48));
        expect(rect.width, greaterThanOrEqualTo(48));
        expect(rect.left, greaterThanOrEqualTo(0));
        expect(rect.right, lessThanOrEqualTo(size.width));
        expect(action.hitTestable(), findsOneWidget);
        final guide = find.byWidgetPredicate(
          (widget) =>
              widget is SelectableText &&
              widget.data == 'https://qfremote.top/help/#qfcore-guide',
          skipOffstage: false,
        );
        await reveal(tester, guide, delta: -120);
        await tester.ensureVisible(guide);
        await tester.pumpAndSettle();
        expect(guide, findsOneWidget);
        final guideRect = tester.getRect(guide);
        expect(guideRect.top, greaterThanOrEqualTo(0));
        expect(guideRect.bottom, lessThanOrEqualTo(size.height));
        expect(find.textContaining('3.0 自助登记暂未开放'), findsOneWidget);
        expect(find.textContaining('只看说明不必退出'), findsOneWidget);
        expect(port.logouts, 0);
        expect(port.opens, 0);
        await reveal(tester, action);
        await tester.tap(action);
        await tester.pumpAndSettle();
        expect(port.logouts, 1);
        expect(port.logins, 1);
        expect(port.opens, 0);
        expect(find.text('暂无可查看设备'), findsNothing);
        expect(guide, findsNothing);
        expect(find.text('重新登录以查看设备').hitTestable(), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
  for (final userStopped in [false, true]) {
    testWidgets(
      'waiting for first frame distinguishes timeout (stop=$userStopped)',
      (tester) async {
        final pending = Completer<QfrNativeLease>();
        final port = DirectoryPort()..holdOpen = pending;
        await signIn(tester, fixture: port);
        await tester.tap(find.text('测试设备一'));
        await tester.pump();
        expect(find.text('正在核对授权并等待新的首帧'), findsOneWidget);
        expect(find.text('选择设备查看（只读）'), findsNothing);
        final cancel = find.widgetWithText(TextButton, '取消查看');
        expect(cancel, findsOneWidget);
        expect(find.text('停止查看'), findsNothing);
        if (userStopped) {
          await tester.tap(cancel);
          await tester.pumpAndSettle();
          expect(cancel, findsNothing);
          // Directory recovery help is for unconfirmed/timed-out directory
          // checks; a user-cancelled view keeps the verified directory, so
          // no recovery help is shown (status text below explains instead).
          expect(find.byType(ProductDirectoryHelp), findsNothing);
          expect(find.text('选择设备查看（只读）'), findsOneWidget);
          expect(find.text('已取消查看。此操作不会撤销设备授权，也不会自动重新连接。可手动选择设备。'), findsOneWidget);
          expect(port.opens, 1);
        }
        await tester.pump(const Duration(seconds: 23));
        await tester.pumpAndSettle();
        const waitExpired = '等待首帧超时，未打开画面。请检查设备和网络，再手动重新选择设备。不会自动重新连接。';
        expect(
          find.text(waitExpired),
          userStopped ? findsNothing : findsOneWidget,
        );
        if (userStopped) expect(find.text('已取消查看。此操作不会撤销设备授权，也不会自动重新连接。可手动选择设备。'), findsOneWidget);
        final selected = find.byKey(const ValueKey('qfr-native-device-one'));
        expect(find.descendant(of: selected, matching: find.text(
          userStopped ? '已取消查看，可手动选择此设备。不会撤销设备授权，也不会自动重新连接。' : '未显示画面。设备和网络正常后，可再次选择此设备。',
        )), findsOneWidget);
        expect(
          find.byKey(const ValueKey('qfr-native-first-frame')),
          findsNothing,
        );
        expect(find.text('测试设备一'), findsOneWidget);
        expect(port.opens, 1);
        expect(port.stops, 1);
        expect(port.logouts, 0);
        pending.completeError(const SocketException('late fixture signal'));
        await tester.pumpAndSettle();
        expect(
          find.text(waitExpired),
          userStopped ? findsNothing : findsOneWidget,
        );
        expect(port.opens, 1);
        expect(port.logouts, 0);
        if (userStopped) expect(find.text('已取消查看。此操作不会撤销设备授权，也不会自动重新连接。可手动选择设备。'), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
  testWidgets('directory work replaces an earlier view notice', (tester) async {
    final held = Completer<QfrNativeLease>();
    final port = DirectoryPort()..holdOpen = held;
    await signIn(tester, fixture: port);
    await tester.tap(find.text('测试设备一'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 23));
    await tester.pumpAndSettle();
    final timeout = find.text('等待首帧超时，未打开画面。请检查设备和网络，再手动重新选择设备。不会自动重新连接。');
    expect(timeout, findsOneWidget);
    await tester.tap(find.text('加载更多设备'));
    await tester.pump();
    expect(find.text('正在加载更多设备。已保留当前列表，查看前仍需核对授权。'), findsOneWidget);
    expect(timeout, findsNothing, reason: 'stale view notice must not compete with the active directory status');
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await tester.pump();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(find.text('重试加载更多设备'), findsOneWidget);
    held.completeError(const SocketException('late fixture view'));
    port.paged.first.$2.complete(port.paged.first.$3);
    await tester.pumpAndSettle();
    expect(find.text('测试设备二'), findsNothing);
    expect(timeout, findsNothing);
    await tester.tap(find.text('重试加载更多设备'));
    await tester.pump();
    expect(port.paged.map((p) => p.$1), ['one', 'one']);
    port.paged.last.$2.complete(port.paged.last.$3);
    await tester.pumpAndSettle();
    expect(find.text('测试设备二'), findsOneWidget);
    expect(find.text('选择设备查看（只读）'), findsOneWidget);
    expect(port.opens, 1);
    expect(port.stops, 1);
    expect(port.logouts, 0);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('view ending without any frame explains a manual retry', (
    tester,
  ) async {
    final port = DirectoryPort()..emptyView = true;
    await signIn(tester, fixture: port);
    final idTile = find.byKey(const ValueKey('qfr-native-id-disclosure-one'));
    expect(idTile, findsNothing);
    await tester.tap(find.text('测试设备一'));
    await tester.pump();
    unawaited(port.emptyFrames!.close());
    await tester.runAsync(() async {
      await Future<void>.delayed(const Duration(milliseconds: 40));
    });
    await tester.pumpAndSettle();
    final notice = find.text('未收到首帧，未显示画面。请检查设备和网络，再手动重新选择设备。不会自动重新连接。');
    expect(notice, findsOneWidget, reason: tester.widgetList<Text>(find.byType(Text)).map((w) => w.data).join(' | '));
    expect(find.textContaining('本次画面已关闭'), findsNothing);
    expect(find.textContaining('等待首帧超时'), findsNothing);
    expect(find.byKey(const ValueKey('qfr-native-first-frame')), findsNothing);
    expect(find.text('测试设备一').hitTestable(), findsOneWidget);
    expect(port.opens, 1);
    expect(port.stops, 1);
    expect(port.logouts, 0);
    await tester.pump(const Duration(seconds: 24));
    expect(notice, findsOneWidget);
    expect(port.opens, 1);
    expect(idTile, findsOneWidget);
    final disclosure = find.descendant(
      of: idTile,
      matching: find.text('核对或复制编号'),
    );
    await tester.ensureVisible(disclosure);
    await tester.tap(disclosure);
    await tester.pumpAndSettle();
    expect(find.descendant(
      of: idTile,
      matching: find.byWidgetPredicate((widget) =>
          widget is SelectableText && widget.data == firstDevice.id),
    ), findsOneWidget);
    expect(port.opens, 1, reason: 'reading the ID must not start a view');
    await tester.tap(disclosure);
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('测试设备一'));
    await tester.tap(find.text('测试设备一'));
    await tester.pump();
    unawaited(port.emptyFrames!.close());
    await tester.runAsync(() async {
      await Future<void>.delayed(const Duration(milliseconds: 40));
    });
    await tester.pumpAndSettle();
    expect(port.opens, 2);
    expect(port.stops, 2);
    expect(port.logouts, 0);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('verification failure ends view without retry', (tester) async {
    final port = DirectoryPort()
      ..openError = const FormatException('fixture verification failure');
    await signIn(tester, fixture: port);
    await tester.tap(find.text('测试设备一'));
    await tester.pumpAndSettle();
    expect(find.text('未显示画面。请重新登录核对授权，再选择设备。'), findsOneWidget);
    expect(find.text('重新登录以查看设备'), findsOneWidget);
    expect(find.text('测试设备一'), findsNothing);
    expect(find.byKey(const ValueKey('qfr-native-first-frame')), findsNothing);
    expect(port.opens, 1);
    expect(port.stops, 1);
    expect(port.logouts, 1);
    expect(port.logins, 1);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('network failure keeps one login, reconnects the same device, and stops on cancel', (tester) async {
    final port = DirectoryPort()
      ..openError = const SocketException('fixture network unavailable');
    await signIn(tester, fixture: port);
    await tester.tap(find.text('测试设备一'));
    await tester.pump();
    expect(find.textContaining('正在自动接回原设备'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 350));
    expect(port.opens, 2);
    port.emptyView = true;
    await tester.pump(const Duration(milliseconds: 750));
    expect(port.opens, 3);
    expect(port.requests.every((v) => v.device.sameScope(firstDevice)), isTrue);
    expect(port.requests.map((v) => v.challenge.nonce).toSet().length, 3);
    expect(port.logins, 1);
    expect(port.logouts, 0);
    await tester.tap(find.text('取消查看'));
    await tester.pump(const Duration(seconds: 25));
    expect(port.opens, 3);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('stream segment reconnects exactly once, stops in backoff and cannot switch device', (tester) async {
    final firstProof = Object();
    final port = DirectoryPort()..emptyView = true..continuity = firstProof;
    await signIn(tester, fixture: port);
    await tester.tap(find.text('测试设备一'));
    await tester.pump();
    unawaited(port.emptyFrames!.close());
    await tester.runAsync(() async {
      await Future<void>.delayed(const Duration(milliseconds: 40));
    });
    await tester.pump();
    expect(port.preserves, [true]);
    port.continuity = Object();
    await tester.pump(const Duration(milliseconds: 350));
    expect(port.requests.last.continuity, same(firstProof));
    expect(port.requests.last.device.sameScope(firstDevice), isTrue);
    unawaited(port.emptyFrames!.close());
    await tester.runAsync(() async {
      await Future<void>.delayed(const Duration(milliseconds: 40));
    });
    await tester.pump();
    await tester.tap(find.text('停止查看'));
    await tester.pump(const Duration(seconds: 30));
    expect(port.opens, 2);
    expect(port.preserves, [true,true,false]);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('only a verified empty directory displays next steps', (
    tester,
  ) async {
    final port = DirectoryPort()..firstDevices = const [];
    await signIn(tester, fixture: port, expectDevices: false);
    final empty = find.text('暂无可查看设备');
    expect(empty, findsOneWidget);
    expect(find.text('选择设备查看（只读）'), findsNothing);
    expect(find.textContaining('电脑端完成设备登记'), findsOneWidget);
    expect(find.text('加载更多设备'), findsNothing);
    final semantics = tester.ensureSemantics();
    expect(
      find.ancestor(
        of: empty,
        matching: find.byWidgetPredicate(
          (widget) =>
              widget is Semantics && widget.properties.liveRegion == true,
        ),
      ),
      findsOneWidget,
    );
    expect(port.paged, isEmpty);
    await tester.tap(find.text('退出登录'));
    await tester.pumpAndSettle();
    expect(empty, findsNothing);
    port.firstDevices = const [firstDevice];
    await tester.tap(find.text('重新登录以查看设备'));
    await tester.pumpAndSettle();
    expect(empty, findsNothing);
    expect(find.text('测试设备一'), findsOneWidget);
    semantics.dispose();
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('verified empty can recheck without signing out or opening a view', (
    tester,
  ) async {
    final port = DirectoryPort()..firstDevices = const [];
    await signIn(tester, fixture: port, expectDevices: false);
    expect(find.text('暂无可查看设备'), findsOneWidget);
    port.firstDevices = const [firstDevice];
    final recheck = find.widgetWithText(OutlinedButton, '重新核对设备');
    await tester.ensureVisible(recheck);
    await tester.tap(recheck);
    await tester.pumpAndSettle();
    expect(find.text('测试设备一'), findsOneWidget);
    expect(find.text('暂无可查看设备'), findsNothing);
    expect(port.logins, 1);
    expect(port.logouts, 0);
    expect(port.opens, 0);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('stopped Android empty recheck ignores late valid data and allows retry', (
    tester,
  ) async {
    final port = DirectoryPort()..firstDevices = const [];
    await signIn(tester, fixture: port, expectDevices: false);
    final old = Completer<QfrNativeDirectory>();
    port
      ..firstDevices = const [nextDevice]
      ..holdFirstPage = old;
    final recheck = find.widgetWithText(OutlinedButton, '重新核对设备');
    await tester.ensureVisible(recheck);
    await tester.tap(recheck);
    await tester.pump();
    expect(find.text('正在重新核对设备…'), findsOneWidget);
    final stop = find.widgetWithText(OutlinedButton, '停止等待设备重查');
    await tester.ensureVisible(stop);
    await tester.tap(stop);
    await tester.pumpAndSettle();
    expect(find.textContaining('已停止等待设备重查'), findsOneWidget);
    expect(find.text('暂无可查看设备'), findsOneWidget);
    final late = port.heldFirstResult!;
    port.firstDevices = const [firstDevice];
    await tester.ensureVisible(recheck);
    await tester.tap(recheck);
    await tester.pumpAndSettle();
    old.complete(late);
    await tester.pumpAndSettle();
    expect(find.text('测试设备一'), findsOneWidget);
    expect(find.text('测试设备二'), findsNothing);
    expect(port.logins, 1);
    expect(port.logouts, 0);
    expect(port.opens, 0);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('sign-in announces progress until first device check finishes', (
    tester,
  ) async {
    final login = Completer<void>();
    final directory = Completer<QfrNativeDirectory>();
    final port = DirectoryPort()
      ..holdLogin = login
      ..holdFirstPage = directory;
    await signIn(tester, fixture: port, expectDevices: false);
    final semantics = tester.ensureSemantics();
    final signInAction = find.widgetWithText(FilledButton, '重新登录以查看设备');
    void expectLive(String label) {
      expect(
        find.ancestor(
          of: find.text(label),
          matching: find.byWidgetPredicate(
            (w) => w is Semantics && w.properties.liveRegion == true,
          ),
        ),
        findsOneWidget,
      );
    }

    expectLive('正在核对登录状态');
    expect(tester.widget<FilledButton>(signInAction).onPressed, isNull);
    await tester.tap(signInAction);
    expect(port.logins, 1);
    login.complete();
    await tester.pumpAndSettle();
    expectLive('正在核对可查看设备');
    expect(find.text('暂无可查看设备'), findsNothing);
    expect(find.text('正在核对登录状态'), findsNothing);
    expect(find.text('测试设备一'), findsNothing);
    expect(tester.widget<FilledButton>(signInAction).onPressed, isNull);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await tester.pump();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(find.textContaining('首次设备核对已中断'), findsOneWidget);
    expect(find.byType(ProductDirectoryHelp), findsOneWidget);
    Future<void> backgroundTwiceKeepsFirstDirectoryNotice() async {
      for (var i = 0; i < 2; i++) {
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
        await tester.pump();
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        await tester.pumpAndSettle();
        expect(find.textContaining('首次设备核对已中断'), findsOneWidget);
        expect(find.byType(ProductDirectoryHelp), findsOneWidget);
        expect(find.text('测试设备一'), findsNothing);
        expect(port.logins, 1);
      }
    }
    await backgroundTwiceKeepsFirstDirectoryNotice();
    directory.completeError(const SocketException('retired fixture request'));
    await tester.pumpAndSettle();
    expect(port.logouts, 1);
    expect(find.text('正在核对可查看设备'), findsNothing);
    expect(find.text('测试设备一'), findsNothing);
    expect(tester.widget<FilledButton>(signInAction).onPressed, isNotNull);
    await tester.tap(signInAction);
    await tester.pumpAndSettle();
    expect(port.logins, 2);
    expect(find.text('测试设备一'), findsOneWidget);
    expect(find.textContaining('首次设备核对已中断'), findsNothing);
    semantics.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  for (final atDirectory in [false, true]) {
    testWidgets('manual cancellation ignores old completion in both sign-in stages ($atDirectory)', (
      tester,
    ) async {
      final lateLogin = Completer<void>();
      final lateDirectory = Completer<QfrNativeDirectory>();
      final port = DirectoryPort()
        ..holdLogin = atDirectory ? null : lateLogin
        ..holdFirstPage = atDirectory ? lateDirectory : null;
      await signIn(tester, fixture: port, expectDevices: false);
      final cancel = find.text(atDirectory ? '停止等待首次设备核对' : '停止等待登录核对');
      await tester.ensureVisible(cancel);
      final button = find.ancestor(of: cancel, matching: find.byType(OutlinedButton));
      expect(tester.getSize(button).height, greaterThanOrEqualTo(48));
      await tester.tap(cancel);
      await tester.pumpAndSettle();
      expect(cancel, findsNothing);
      expect(find.text('测试设备一'), findsNothing);
      expect(port.logins, 1);
      expect(port.logouts, atDirectory ? 1 : 0);
      await tester.tap(find.text('重新登录以查看设备'));
      await tester.pumpAndSettle();
      expect(port.logins, 2);
      expect(find.byType(ProductDirectoryHelp), findsNothing);
      expect(find.text('测试设备一'), findsOneWidget);
      if (atDirectory) {
        lateDirectory.completeError(const SocketException('retired test directory'));
      } else {
        lateLogin.complete();
      }
      await tester.pumpAndSettle();
      expect(port.logouts, 1);
      expect(port.opens, 0);
      expect(find.text('测试设备一'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  }

  testWidgets('signed-in toolbar title stays readable at 320px and 200%', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 480);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final port = await signIn(tester);
    final title = find.descendant(
      of: find.byType(AppBar),
      matching: find.textContaining('只读查看'),
    );
    final paragraph = tester.renderObject<RenderParagraph>(title);
    expect(
      paragraph.getMaxIntrinsicWidth(double.infinity),
      lessThanOrEqualTo(paragraph.size.width),
      reason: 'The toolbar title must fit beside the sign-out action',
    );
    final logout = find.byTooltip('退出登录');
    expect(logout.hitTestable(), findsOneWidget);
    expect(tester.getSize(logout).width, greaterThanOrEqualTo(48));
    expect(tester.getSize(logout).height, greaterThanOrEqualTo(48));
    await tester.tap(logout);
    await tester.pumpAndSettle();
    expect(port.logouts, 1);
    expect(find.text('测试设备一'), findsNothing);
    expect(find.text('重新登录以查看设备'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'same-name directory actions identify device and read-only role',
    (tester) async {
      tester.view.physicalSize = const Size(320, 730);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      final semantics = tester.ensureSemantics();
      final fixture = DirectoryPort()
        ..firstDevices = const [
          QfrNativeDevice(id: 'one', label: '同名工作电脑', binding: 1, access: 1),
          QfrNativeDevice(id: 'two', label: '同名工作电脑', binding: 1, access: 1),
        ];
      await signIn(tester, fixture: fixture, expectDevices: false);
      expect(find.text('同名工作电脑', skipOffstage: false), findsNWidgets(2));
      final heading = find.text('选择设备查看（只读）');
      expect(heading, findsOneWidget);
      expect(tester.getSemantics(heading).flagsCollection.isHeader, isTrue);
      final firstRow = find.byKey(const ValueKey('qfr-native-device-one'));
      expect(tester.getRect(heading).bottom, lessThanOrEqualTo(tester.getRect(firstRow).top));
      for (final id in ['one', 'two']) {
        final row =
            find.byKey(ValueKey('qfr-native-device-$id'), skipOffstage: false);
        await reveal(tester, row);
        final info = tester.getSemantics(row).getSemanticsData();
        expect(info.label, '只读查看，同名工作电脑，设备编号：$id');
        expect(info.hasAction(SemanticsAction.tap), isTrue);
        expect(find.text('设备编号：$id'), findsOneWidget);
        expect(info.hint, '名称相近，请核对设备编号。');
        expect(find.descendant(of: row, matching: find.text('名称相近，请核对设备编号。')), findsOneWidget);
      }
      final manual = find.widgetWithText(ExpansionTile, '核对或复制编号',
          skipOffstage: false);
      expect(manual, findsNWidgets(2));
      for (final (index, id) in ['one', 'two'].indexed) {
        final title = find.descendant(
          of: manual.at(index), matching: find.text('核对或复制编号'),
        );
        expect(tester.widget<Text>(title).semanticsLabel,
            '核对或复制编号：同名工作电脑，设备编号：$id');
      }
      await reveal(tester, manual.first, delta: -160);
      await tester.tap(manual.first);
      await tester.pumpAndSettle();
      final field = find.widgetWithText(SelectableText, 'one');
      expect(field, findsOneWidget);
      expect(tester.widget<SelectableText>(field).textDirection, TextDirection.ltr);
      expect(fixture.opens, 0);
      expect(fixture.logins, 1);
      expect(tester.takeException(), isNull);
      semantics.dispose();
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('waiting shows the chosen device number and clears it on cancel', (tester) async {
    tester.view.physicalSize = const Size(320, 790);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final semantics = tester.ensureSemantics();
    final pending = Completer<QfrNativeLease>();
    final port = DirectoryPort()
      ..holdOpen = pending
      ..firstDevices = const [
        QfrNativeDevice(id: 'first-pc', label: 'Office PC', binding: 1, access: 1),
        QfrNativeDevice(id: 'second-pc', label: 'Office PC', binding: 1, access: 1),
      ];
    await signIn(tester, fixture: port, expectDevices: false);
    final target = find.byKey(const ValueKey('qfr-current-view-target'));
    expect(target, findsNothing);
    final row = find.byKey(const ValueKey('qfr-native-device-second-pc'),
        skipOffstage: false);
    await reveal(tester, row);
    await tester.tap(row);
    await tester.pumpAndSettle();
    await reveal(
        tester,
        find.byKey(const ValueKey('qfr-current-view-target'),
            skipOffstage: false),
        delta: -160);
    expect(target, findsOneWidget, reason: 'waiting must name the selected device, not just say to wait');
    final label = tester.getSemantics(target).getSemanticsData().label;
    expect(label, contains('Office PC'));
    expect(label, contains('second-pc'));
    expect(label, isNot(contains('first-pc')));
    final other = find.byKey(const ValueKey('qfr-native-device-first-pc'),
        skipOffstage: false);
    await reveal(tester, other);
    final blocked = tester.getSemantics(other).getSemanticsData();
    const hint = '请先点“取消查看”，再选择设备。';
    expect(blocked.hint, hint);
    expect(blocked.hasAction(SemanticsAction.tap), isFalse);
    expect(find.descendant(of: other, matching: find.text(hint)), findsOneWidget);
    final cancel = find.text('取消查看', skipOffstage: false);
    await reveal(tester, cancel, delta: -160);
    await tester.tap(cancel);
    await tester.pumpAndSettle();
    expect(target, findsNothing);
    await reveal(tester, other);
    final ready = tester.getSemantics(other).getSemanticsData();
    expect(ready.hint, '名称相近，请核对设备编号。');
    expect(ready.hasAction(SemanticsAction.tap), isTrue);
    expect(find.text(hint), findsNothing);
    await reveal(tester, row);
    final returned = tester.getSemantics(row).getSemanticsData();
    expect(returned.hint, '已取消查看，可手动选择此设备。不会撤销设备授权，也不会自动重新连接。');
    expect(returned.hasAction(SemanticsAction.tap), isTrue);
    pending.completeError(const SocketException('late local fixture'));
    await tester.pumpAndSettle();
    expect(target, findsNothing);
    expect(port.opens, 1);
    expect(port.stops, 1);
    expect(tester.takeException(), isNull);
    semantics.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('same-name hint appears after a later verified page', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 800);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final semantics = tester.ensureSemantics();
    final fixture = DirectoryPort()
      ..firstDevices = const [
        QfrNativeDevice(id: 'one', label: 'Office PC', binding: 1, access: 1),
      ]
      ..continuationDevices = const [
        QfrNativeDevice(id: 'two', label: 'OFFICE PC', binding: 1, access: 1),
      ];
    await signIn(tester, fixture: fixture, expectDevices: false);
    final hint =
        find.text('有同名设备，请核对完整设备编号，不能只凭名称。', skipOffstage: false);
    expect(hint, findsNothing);
    await tester.tap(find.text('加载更多设备'));
    await tester.pump();
    expect(hint, findsNothing);
    fixture.paged.single.$2.complete(fixture.paged.single.$3);
    await tester.pumpAndSettle();
    await reveal(tester, hint);
    expect(hint, findsOneWidget);
    expect(tester.getSemantics(hint).flagsCollection.isLiveRegion, isTrue);
    for (final id in ['one','two']) {
      final row =
          find.byKey(ValueKey('qfr-native-device-$id'), skipOffstage: false);
      await reveal(tester, row, delta: id == 'one' ? -160 : 160);
      expect(tester.getSemantics(row).getSemanticsData().label, contains('设备编号：$id'));
    }
    expect(tester.takeException(), isNull);
    expect(fixture.opens, 0);
    final logout = find.byTooltip('退出登录', skipOffstage: false);
    await reveal(tester, logout, delta: -160);
    await tester.tap(logout);
    await tester.pumpAndSettle();
    expect(hint, findsNothing);
    expect(fixture.logouts, 1);
    semantics.dispose();
    await tester.pumpWidget(const SizedBox());
  });

  for (final outcome in ['timeout', 'network', 'unconfirmed']) {
    testWidgets(
      'first directory $outcome explains fresh retry',
      (tester) async {
        final first = Completer<QfrNativeDirectory>();
        final fixture = DirectoryPort()..holdFirstPage = first;
        await signIn(tester, fixture: fixture, expectDevices: false);
        if (outcome == 'timeout') {
          await tester.pump(const Duration(seconds: 9));
        } else {
          first.completeError(
            outcome == 'network'
                ? const SocketException('fixture transport disconnected')
                : const FormatException('fixture directory unavailable'),
          );
        }
        await tester.pumpAndSettle();
        expect(fixture.logouts, 1);
        expect(fixture.logins, 1);
        final title = switch (outcome) {
          'timeout' => '首次设备核对超时，未显示设备。请检查网络，再点“重新登录以查看设备”。',
          'network' => '首次设备核对未能连接网络，未显示设备。请检查网络，再点“重新登录以查看设备”。',
          _ => '首次设备列表未能确认。未显示设备，请点“重新登录以查看设备”重试。',
        };
        final notice = '$title 登录核对通过前，此页不会显示设备目录；这不代表设备已被删除或解绑。';
        expect(find.text(notice), findsOneWidget);
        expect(find.text('测试设备一'), findsNothing);
        expect(find.text('暂无可查看设备'), findsNothing);
        expect(fixture.opens, 0);
        await tester.tap(find.text('重新登录以查看设备'));
        await tester.pumpAndSettle();
        expect(fixture.logins, 2);
        expect(find.text('测试设备一'), findsOneWidget);
        expect(find.text(notice), findsNothing);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }

  testWidgets(
    'page timeout keeps the verified list and retries the same cursor',
    (tester) async {
      tester.view.physicalSize = const Size(320, 420);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      final port = await signIn(tester);
      final more = find.widgetWithText(TextButton, '加载更多设备',
          skipOffstage: false);
      await reveal(tester, more);
      await tester.tap(more);
      await tester.pump();
      final device =
          find.widgetWithText(ListTile, '测试设备一', skipOffstage: false);
      await reveal(tester, device, delta: -160);
      expect(tester.widget<ListTile>(device).enabled, false);
      expect(find.text('正在核对下一页，核对结束后可再选择设备。'), findsOneWidget);
      await tester.tap(device);
      await tester.pump();
      expect(port.opens, 0, reason: 'pending directory must not open a view');
      await tester.pump(const Duration(seconds: 9));
      await tester.pumpAndSettle();
      expect(port.logouts, 0);
      await reveal(tester, device, delta: -160);
      expect(find.text('测试设备一'), findsOneWidget);
      final retry = find.widgetWithText(TextButton, '重试加载更多设备',
          skipOffstage: false);
      expect(retry, findsOneWidget);
      await reveal(tester, retry);
      expect(find.text('加载更多设备超时。已保留当前列表，可点“重试加载更多设备”。',
          skipOffstage: false), findsOneWidget);
      expect(tester.widget<ListTile>(device).enabled, true);
      expect(find.text('加载更多设备'), findsNothing);
      expect(port.paged, hasLength(1));
      final bounds = tester.getRect(retry);
      expect(bounds.height, greaterThanOrEqualTo(48));
      expect(bounds.width, greaterThanOrEqualTo(48));
      expect(bounds.left, greaterThanOrEqualTo(0));
      expect(bounds.right, lessThanOrEqualTo(320));
      expect(retry.hitTestable(), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.tap(retry);
      await tester.pumpAndSettle();
      expect(retry, findsNothing);
      expect(port.paged.map((p) => p.$1), ['one', 'one']);
      port.paged.first.$2.complete(port.paged.first.$3);
      await tester.pumpAndSettle();
      expect(find.text('测试设备二'), findsNothing);
      port.paged.last.$2.complete(port.paged.last.$3);
      await tester.pumpAndSettle();
      expect(find.text('测试设备二'), findsOneWidget);
      expect(find.text('加载更多设备超时。已保留当前列表，可点“重试加载更多设备”。'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('stopping the next-page wait keeps verified devices and ignores the old result', (tester) async {
    final port = await signIn(tester);
    final more = find.widgetWithText(TextButton, '加载更多设备');
    await tester.ensureVisible(more);
    await tester.tap(more);
    await tester.pump();
    final stop = find.widgetWithText(TextButton, '停止等待下一页');
    await tester.ensureVisible(stop);
    await tester.tap(stop);
    await tester.pumpAndSettle();
    expect(stop, findsNothing);
    expect(find.text('测试设备一'), findsOneWidget);
    expect(find.text('测试设备二'), findsNothing);
    expect(find.text('已停止等待下一页。保留当前已核对的设备；可点“重试加载更多设备”。'), findsOneWidget);
    final retry = find.widgetWithText(TextButton, '重试加载更多设备');
    await tester.ensureVisible(retry);
    await tester.tap(retry);
    await tester.pump();
    expect(port.paged.map((page) => page.$1), ['one', 'one']);
    port.paged.first.$2.complete(port.paged.first.$3);
    await tester.pumpAndSettle();
    expect(find.text('测试设备二'), findsNothing);
    port.paged.last.$2.complete(port.paged.last.$3);
    await tester.pumpAndSettle();
    expect(find.text('测试设备二'), findsOneWidget);
    expect(port.opens, 0);
    expect(port.logouts, 0);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'pagination announces progress and completion without hiding verified rows',
    (tester) async {
      final port = await signIn(tester);
      final semantics = tester.ensureSemantics();
      final more = find.widgetWithText(TextButton, '加载更多设备');
      await tester.tap(more);
      await tester.pump();
      expect(find.text('测试设备一'), findsOneWidget);
      expect(tester.widget<TextButton>(more).onPressed, isNull);
      void expectLive(String label) {
        final region = find.ancestor(
          of: find.text(label),
          matching: find.byWidgetPredicate(
            (widget) =>
                widget is Semantics && widget.properties.liveRegion == true,
          ),
        );
        expect(region, findsOneWidget);
      }

      expectLive('正在加载更多设备。已保留当前列表，查看前仍需核对授权。');
      port.paged.single.$2.complete(port.paged.single.$3);
      await tester.pumpAndSettle();
      expect(find.text('测试设备二'), findsOneWidget);
      expect(more, findsNothing);
      expectLive('本页新增 1 台设备。已到列表末尾。');
      semantics.dispose();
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
      expect(port.paged, hasLength(1));
      expect(port.opens, 0);
      final notice = find.text('加载更多设备已中断。已保留当前列表，可点“重试加载更多设备”。');
      expect(notice, findsOneWidget);
      expect(
        find.ancestor(
          of: notice,
          matching: find.byWidgetPredicate(
            (widget) =>
                widget is Semantics && widget.properties.liveRegion == true,
          ),
        ),
        findsOneWidget,
      );
      final retry = find.widgetWithText(TextButton, '重试加载更多设备');
      expect(retry, findsOneWidget);
      await tester.tap(retry);
      await tester.pump();
      expect(port.paged.map((p) => p.$1), ['one', 'one']);
      expect(notice, findsNothing);
      port.paged.last.$2.complete(port.paged.last.$3);
      await tester.pumpAndSettle();
      expect(find.text('测试设备二'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );

  for (final network in [true, false]) {
    testWidgets('page failure gives a safe sign-in path (network=$network)', (
      tester,
    ) async {
      final port = await signIn(tester);
      await tester.tap(find.text('加载更多设备'));
      await tester.pump();
      port.paged.last.$2.completeError(
        network
            ? const SocketException('fixture transport offline')
            : StateError('fixture account not confirmed'),
      );
      await tester.pumpAndSettle();
      expect(port.logouts, 1);
      expect(find.text('测试设备一'), findsNothing);
      final retry = find.text('重新登录以查看设备');
      expect(retry, findsOneWidget);
      final message = network
          ? '加载更多设备时网络中断。请检查网络，再点“重新登录以查看设备”。'
          : '未能继续核对设备。请点“重新登录以查看设备”。';
      final explanation = '$message 登录核对通过前，此页不会显示设备目录；这不代表设备已被删除或解绑。';
      expect(find.text(explanation), findsOneWidget);
      expect(find.ancestor(
        of: find.text(explanation),
        matching: find.byWidgetPredicate(
          (widget) => widget is Semantics && widget.properties.liveRegion == true,
        ),
      ), findsOneWidget);
      expect(port.logins, 1);
      expect(port.opens, 0);
      await tester.tap(retry);
      await tester.pumpAndSettle();
      expect(port.logins, 2);
      expect(find.text(explanation), findsNothing);
      expect(find.text('测试设备一'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  }
}
