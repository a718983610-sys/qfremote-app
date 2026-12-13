import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/core/widgets.dart';
import 'package:qfremote/ui/overlays.dart';
import 'package:qfremote/ui/theme.dart';

const _palette = QfPalette(QfThemeMode.dark, catalogId: 'pro-black-gold');

void main() {
  testWidgets('离线：倒计时、探活、停止分开；不承诺恢复，不编造错误码或重试数', (t) async {
    var clicks = 0;
    Future<void> show(int seconds, {bool stopped = false}) => t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: OfflineView(
            palette: _palette,
            secondsLeft: seconds,
            attempts: stopped ? 10 : null,
            autoRetryStopped: stopped,
            onRetryNow: () => clicks++,
          ),
        ),
      ),
    );
    await show(5);
    expect(find.textContaining('5 秒后自动重试'), findsOneWidget);
    expect(find.textContaining('正在重试'), findsNothing);
    expect(find.textContaining('自动回到控制台'), findsNothing);
    expect(find.textContaining('— / 10 次。错误码：—'), findsOneWidget);
    for (final seconds in [0, -1]) {
      await show(seconds);
      expect(find.textContaining('秒后'), findsNothing);
      expect(find.textContaining('正在检查服务器连接'), findsOneWidget);
    }
    await show(0, stopped: true);
    expect(find.textContaining('已停止自动重试'), findsOneWidget);
    expect(find.textContaining('10 / 10 次'), findsOneWidget);
    expect(find.textContaining('正在检查'), findsNothing);
    expect(clicks, 0);
    await t.tap(find.text('立即重试'));
    expect(clicks, 1);
  });

  testWidgets('主框 404：超时只恢复按钮，旧回执和卸载后异常均不影响下一次', (t) async {
    final pending = <Completer<void>>[];
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: PageNotFoundView(
            palette: _palette,
            onRetry: () {
              final ack = Completer<void>();
              pending.add(ack);
              return ack.future;
            },
          ),
        ),
      ),
    );
    final face = find.byType(FilledButton);
    expect(t.getSize(find.byType(QfButton)).height, greaterThanOrEqualTo(44));
    expect(
      t.widget<FilledButton>(face).style!.backgroundColor!.resolve({}),
      _palette.brand,
    );
    await t.tap(find.text('重试'));
    await t.pump();
    expect(t.widget<FilledButton>(face).onPressed, isNull);
    await t.pump(const Duration(seconds: 15));
    expect(find.textContaining('未能确认页面加载结果'), findsOneWidget);
    expect(pending, hasLength(1));
    await t.tap(find.text('重试'));
    await t.pump();
    pending.first.completeError(StateError('old'));
    await t.pump();
    expect(find.text('正在重试…'), findsOneWidget);
    expect(pending, hasLength(2));
    await t.pumpWidget(const SizedBox.shrink());
    pending.last.completeError(StateError('disposed'));
    await t.pump(const Duration(seconds: 20));
    expect(t.takeException(), isNull);
  });
}
