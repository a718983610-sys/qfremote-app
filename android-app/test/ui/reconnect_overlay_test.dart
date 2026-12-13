import 'dart:async';

import 'package:flutter/material.dart';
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
                  child: GestureDetector(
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
