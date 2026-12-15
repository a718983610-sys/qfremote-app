import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/overlays.dart';
import 'package:qfremote/ui/theme.dart';

Future<void> _mount(WidgetTester t, Widget cover) async {
  t.view.physicalSize = const Size(400, 900);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
  final behind = FocusNode();
  addTearDown(behind.dispose);
  await t.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: SizedBox.expand(
          child: Stack(
            children: [
              TextButton(
                focusNode: behind,
                onPressed: () {},
                child: const Text('底层'),
              ),
              Positioned.fill(child: cover),
            ],
          ),
        ),
      ),
    ),
  );
  behind.requestFocus();
  await t.pump();
  expect(behind.hasFocus, isTrue);
  for (var i = 0; i < 4; i++) {
    await t.sendKeyEvent(LogicalKeyboardKey.tab);
    await t.pump();
    expect(behind.hasFocus, isFalse, reason: '第 ${i + 1} 次 Tab 仍不能回到被盖住的按钮');
  }
}

void main() {
  const palette = QfPalette(QfThemeMode.dark);

  testWidgets('启动恢复盖挡住底层焦点', (t) async {
    await _mount(
      t,
      SplashView(
        palette: palette,
        version: '3.0.0',
        note: '正在恢复登录…',
        onCancelRecovery: () {},
      ),
    );
    expect(find.text('取消恢复，直接登录'), findsOneWidget);
  });

  testWidgets('离线卡挡住底层焦点', (t) async {
    await _mount(
      t,
      OfflineView(
        palette: palette,
        secondsLeft: 3,
        attempts: 1,
        onRetryNow: () {},
      ),
    );
  });

  testWidgets('404 重试进行中焦点不落到被盖住的页面', (t) async {
    t.view.physicalSize = const Size(400, 900);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final behind = FocusNode();
    addTearDown(behind.dispose);
    final pending = Completer<void>();
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox.expand(
            child: Stack(
              children: [
                TextButton(
                  focusNode: behind,
                  onPressed: () {},
                  child: const Text('底层'),
                ),
                Positioned.fill(
                  child: PageNotFoundView(
                    palette: palette,
                    onRetry: () => pending.future,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    await t.tap(find.text('重试'));
    await t.pump();
    expect(find.text('正在重试…'), findsOneWidget);
    await t.sendKeyEvent(LogicalKeyboardKey.tab);
    await t.pump();
    expect(behind.hasFocus, isFalse);
    pending.complete();
    await t.pump();
  });
}
