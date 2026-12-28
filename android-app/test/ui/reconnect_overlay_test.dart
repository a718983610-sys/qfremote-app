import 'dart:async';
import 'dart:ui' show SemanticsAction;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/data/session/reconnect_policy.dart';
import 'package:qfremote/data/session/reconnect_wiring.dart';
import 'package:qfremote/ui/reconnect_overlay.dart';
import 'package:qfremote/ui/theme.dart';

import '../data/session/reconnect_wiring_test.dart' show FakeReconnectTransport;

// Actual session and overlay; the page behind them is an inert touch counter.
Future<ReconnectSession> mountOverlay(
  WidgetTester tester,
  FakeReconnectTransport transport,
  VoidCallback onTap, {
  required QfThemeMode mode,
  required Size size,
  Widget? background,
}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = size;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  StateSetter? refresh;
  final session = ReconnectSession(
    transport: transport,
    onStateChanged: () => refresh?.call(() {}),
  );
  await session.start(deviceId: 'test-device-1');
  await tester.pumpWidget(
    MaterialApp(
      theme: mode == QfThemeMode.dark ? QfTheme.dark() : QfTheme.light(),
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(2)),
        child: child!,
      ),
      home: Scaffold(
        body: StatefulBuilder(
          builder: (context, setState) {
            refresh = setState;
            return Stack(
              children: [
                Positioned.fill(
                  child:
                      background ??
                      GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: onTap,
                      ),
                ),
                if (session.isReconnecting)
                  Positioned.fill(
                    child: ReconnectOverlay(
                      palette: QfPalette(mode),
                      session: session,
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    ),
  );
  return session;
}

void main() {
  for (final viaKeyboard in [false, true]) {
    testWidgets('遮罩隔离底层操作，取消收尾仍不放行，撤罩后恢复：${viaKeyboard ? "键盘" : "读屏"}', (
      t,
    ) async {
      var hits = 0;
      final behind = FocusNode();
      addTearDown(behind.dispose);
      final pending = Completer<ResumeResult>();
      final transport = FakeReconnectTransport()..resumeGate = pending;
      final session = await mountOverlay(
        t,
        transport,
        () => hits++,
        mode: QfThemeMode.dark,
        size: const Size(360, 620),
        background: Center(
          child: TextButton(
            focusNode: behind,
            onPressed: () => hits++,
            child: const Text('底层操作'),
          ),
        ),
      );
      try {
        behind.requestFocus();
        await t.pumpAndSettle();
        expect(behind.hasPrimaryFocus, isTrue);
        expect(find.semantics.byLabel('底层操作').evaluate(), hasLength(1));
        final result = session.reconnect();
        await t.pumpAndSettle();
        final cancel = find.text('取消重连');
        expect(cancel, findsOneWidget);
        if (viaKeyboard) {
          // 已按下的回车不应触发背景按钮，也不应替用户选择取消。
          await t.sendKeyEvent(LogicalKeyboardKey.enter);
          await t.pumpAndSettle();
          expect(hits, 0);
          expect(session.isCancelling, isFalse);
          for (var i = 0; i < 3; i++) {
            await t.sendKeyEvent(LogicalKeyboardKey.tab);
            await t.pumpAndSettle();
            expect(Focus.of(t.element(cancel)).hasFocus, isTrue);
            expect(behind.hasFocus, isFalse);
          }
          await t.sendKeyEvent(LogicalKeyboardKey.enter);
        } else {
          expect(find.semantics.byLabel('底层操作').evaluate(), isEmpty);
          final data = t.getSemantics(cancel).getSemanticsData();
          expect(data.flagsCollection.isButton, isTrue);
          expect(data.hasAction(SemanticsAction.tap), isTrue);
          t.semantics.tap(find.semantics.byLabel('取消重连'));
        }
        await t.pumpAndSettle();
        expect(session.isCancelling, isTrue);
        expect(find.text('正在取消重连…'), findsOneWidget);
        expect(find.semantics.byLabel('底层操作').evaluate(), isEmpty);
        expect(
          t
              .getSemantics(cancel)
              .getSemanticsData()
              .hasAction(SemanticsAction.tap),
          isFalse,
        );
        for (final key in [
          LogicalKeyboardKey.tab,
          LogicalKeyboardKey.enter,
          LogicalKeyboardKey.space,
        ]) {
          await t.sendKeyEvent(key);
          await t.pumpAndSettle();
          expect(behind.hasFocus, isFalse);
        }
        expect(hits, 0);
        pending.completeError(const ReconnectFailure.network());
        await t.pumpAndSettle();
        expect(await result, isFalse);
        expect(find.byType(ReconnectOverlay), findsNothing);
        expect(find.semantics.byLabel('底层操作').evaluate(), hasLength(1));
        if (!behind.hasPrimaryFocus) {
          await t.sendKeyEvent(LogicalKeyboardKey.tab);
          await t.pumpAndSettle();
        }
        expect(behind.hasPrimaryFocus, isTrue);
        await t.sendKeyEvent(LogicalKeyboardKey.enter);
        await t.pumpAndSettle();
        expect(hits, 1);
        expect(transport.resumeCalls, 1);
        expect(t.takeException(), isNull);
      } finally {
        await session.stop();
      }
    });
  }

  for (final dialogFirst in [true, false]) {
    testWidgets('${dialogFirst ? "已有" : "新开"}弹窗时不抢焦点，关闭后可键盘取消且不穿透', (t) async {
      final behind = FocusNode();
      addTearDown(behind.dispose);
      var hits = 0;
      final dialogFocus = FocusNode();
      addTearDown(dialogFocus.dispose);
      final transport = FakeReconnectTransport(
        resumeScript: [const ReconnectFailure.network()],
      );
      final session = await mountOverlay(
        t,
        transport,
        () {},
        mode: QfThemeMode.light,
        size: const Size(380, 620),
        background: Center(
          child: TextButton(
            focusNode: behind,
            onPressed: () => hits++,
            child: const Text('底层操作'),
          ),
        ),
      );
      try {
        behind.requestFocus();
        await t.pumpAndSettle();
        expect(behind.hasPrimaryFocus, isTrue);
        late final Future<bool> result;
        if (!dialogFirst) {
          result = session.reconnect();
          await t.pumpAndSettle();
        }
        final dialog = showDialog<void>(
          context: t.element(find.byType(Scaffold)),
          builder: (context) => AlertDialog(
            actions: [
              TextButton(
                focusNode: dialogFocus,
                autofocus: true,
                onPressed: () => Navigator.of(context).pop(),
                child: const Text('知道了'),
              ),
            ],
          ),
        );
        await t.pumpAndSettle();
        expect(dialogFocus.hasPrimaryFocus, isTrue);
        if (dialogFirst) {
          result = session.reconnect();
          await t.pumpAndSettle();
        }
        expect(dialogFocus.hasPrimaryFocus, isTrue);
        await t.sendKeyEvent(LogicalKeyboardKey.enter);
        await t.pumpAndSettle();
        expect(find.byType(AlertDialog), findsNothing);
        await dialog;
        expect(session.isReconnecting, isTrue);
        expect(behind.hasFocus, isFalse);
        await t.sendKeyEvent(LogicalKeyboardKey.enter);
        await t.pumpAndSettle();
        expect(hits, 0);
        expect(session.isReconnecting, isTrue);
        await t.sendKeyEvent(LogicalKeyboardKey.tab);
        await t.pumpAndSettle();
        expect(Focus.of(t.element(find.text('取消重连'))).hasFocus, isTrue);
        await t.sendKeyEvent(LogicalKeyboardKey.enter);
        await t.pumpAndSettle();
        expect(await result, isFalse);
        expect(transport.resumeCalls, 1);
      } finally {
        await session.stop();
      }
    });
  }

  for (final mode in QfThemeMode.values) {
    testWidgets('窄屏 200% · ${mode.name}：取消等待立刻撤遮罩；按钮不穿透', (t) async {
      var hits = 0;
      final transport = FakeReconnectTransport(
        resumeScript: [const ReconnectFailure.network()],
      );
      final session = await mountOverlay(
        t,
        transport,
        () => hits++,
        mode: mode,
        size: const Size(320, 480),
      );
      try {
        final result = session.reconnect();
        await t.pump();
        await t.pump();
        final button = find.text('取消重连');
        expect(find.textContaining('第 1 次'), findsOneWidget);
        expect(MediaQuery.textScalerOf(t.element(button)).scale(16), 32);
        await t.tapAt(const Offset(4, 4));
        expect(hits, 0);
        await t.ensureVisible(button);
        await t.pump();
        expect(button.hitTestable(), findsOneWidget);
        await t.tap(button);
        await t.pump();
        await t.pump();
        expect(await result, isFalse);
        expect(find.byType(ReconnectOverlay), findsNothing);
        expect(hits, 0);
        await t.tapAt(const Offset(4, 4));
        expect(hits, 1);
        await t.pump(const Duration(seconds: 6));
        expect(transport.resumeCalls, 1);
        expect(t.takeException(), isNull);
      } finally {
        await session.stop();
      }
    });
  }

  testWidgets('矮横屏 200%：取消在途时只显示收尾状态，不重复点、不透传、不挂住', (t) async {
    var hits = 0;
    final transport = FakeReconnectTransport()
      ..resumeGate = Completer<ResumeResult>();
    final session = await mountOverlay(
      t,
      transport,
      () => hits++,
      mode: QfThemeMode.dark,
      size: const Size(480, 240),
    );
    try {
      final result = session.reconnect();
      await t.pump();
      await t.pump();
      final cancel = find.text('取消重连');
      await t.ensureVisible(cancel);
      await t.pump();
      expect(cancel.hitTestable(), findsOneWidget);
      await t.tap(cancel);
      await t.pump();
      expect(find.text('正在取消重连…'), findsOneWidget);
      expect(find.textContaining('不会再次重试'), findsOneWidget);
      expect(
        t.widget<FilledButton>(find.byType(FilledButton)).onPressed,
        isNull,
      );
      await t.tapAt(const Offset(4, 4));
      expect(hits, 0);
      transport.resumeGate!.completeError(const ReconnectFailure.network());
      await t.pump();
      await t.pump();
      expect(await result, isFalse);
      expect(find.byType(ReconnectOverlay), findsNothing);
      expect(transport.resumeCalls, 1);
      expect(t.takeException(), isNull);
    } finally {
      await session.stop();
    }
  });

  testWidgets('网络五次耗尽后自动撤遮罩，手动入口重新可点', (t) async {
    var hits = 0;
    final transport = FakeReconnectTransport(
      resumeScript: [const ReconnectFailure.network()],
    );
    final session = await mountOverlay(
      t,
      transport,
      () => hits++,
      mode: QfThemeMode.light,
      size: const Size(320, 480),
    );
    try {
      final result = session.reconnect();
      await t.pump();
      await t.pump();
      for (var attempt = 1; attempt < 5; attempt++) {
        expect(find.textContaining('第 $attempt 次'), findsOneWidget);
        await t.pump(const Duration(seconds: 5));
        await t.pump();
      }
      expect(await result, isFalse);
      expect(transport.resumeCalls, 5);
      expect(find.byType(ReconnectOverlay), findsNothing);
      await t.tapAt(const Offset(4, 4));
      expect(hits, 1);
      expect(t.takeException(), isNull);
    } finally {
      await session.stop();
    }
  });
}
