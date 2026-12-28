import 'dart:async';
import 'dart:io';
import 'dart:ui' show SemanticsRole;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/manifest.dart';
import 'package:qfremote/ui/force_update.dart';
import 'package:qfremote/ui/reduced_motion.dart';
import 'package:qfremote/ui/theme.dart';

const _palette = QfPalette(QfThemeMode.dark, catalogId: 'pro-black-gold');

Widget _app(Widget child, {required bool reduced, double scale = 1}) =>
    MaterialApp(
      theme: QfTheme.dark().copyWith(splashFactory: NoSplash.splashFactory),
      builder: (context, screen) => MediaQuery(
        data: MediaQuery.of(context).copyWith(
          disableAnimations: reduced,
          textScaler: TextScaler.linear(scale),
        ),
        child: screen!,
      ),
      home: Scaffold(body: child),
    );

void main() {
  for (final reduced in [true, false]) {
    testWidgets('立即更新：未知、已知、完成分别朗读，等待核对不能提前读成已完成；减动=$reduced', (t) async {
      final ready = Completer<File>();
      late void Function(int, int?, int?) update;
      var opened = 0;
      await t.pumpWidget(
        _app(
          ForceUpdateView(
            palette: _palette,
            currentVersion: '3.0.0',
            entry: const ReleaseEntry(
              version: '3.0.1',
              notes: '',
              url: 'https://example.invalid/app.apk',
              sha256: '00',
              size: 1000,
            ),
            download: (entry, report) {
              update = report;
              return ready.future;
            },
            openInstaller: (_) async {
              opened++;
            },
          ),
          reduced: reduced,
        ),
      );
      try {
        await t.tap(find.text('立即更新'));
        await t.pump();
        final unknown = find.semantics
            .byLabel('进度待确认')
            .evaluate()
            .single
            .getSemanticsData();
        expect(unknown.role, SemanticsRole.loadingSpinner);
        expect(unknown.value, isEmpty);
        expect((unknown.minValue, unknown.maxValue), (null, null));
        expect(find.text('进行中'), findsOneWidget);
        expect(find.text('等待中'), findsOneWidget);
        expect(find.semantics.byLabel('下载安装包，进行中').evaluate(), hasLength(1));
        expect(find.semantics.byLabel('完整性核对，等待中').evaluate(), hasLength(1));
        expect(find.byIcon(Icons.circle_outlined), findsOneWidget);
        expect(
          find.byType(QfLoadingIndicator),
          reduced ? findsNothing : findsOneWidget,
        );
        update(420, 1000, 42);
        await t.pump();
        final progress = find.semantics
            .byLabel('进度')
            .evaluate()
            .single
            .getSemanticsData();
        expect(progress.role, SemanticsRole.progressBar);
        expect(progress.value, '42%');
        expect((progress.minValue, progress.maxValue), ('0', '100'));
        expect(find.text('42%'), findsOneWidget);
        expect(find.text('打开安装包'), findsNothing);
        await t.pump(const Duration(seconds: 8));
        await t.pump();
        final warning = find.semantics
            .byLabel(RegExp('8 秒无下载进展'))
            .evaluate()
            .single;
        expect(warning.getSemanticsData().flagsCollection.isLiveRegion, isTrue);
        expect(find.text('已完成'), findsNothing);
        ready.complete(File('unused-local-fixture.apk'));
        await t.pumpAndSettle();
        expect(find.text('已完成'), findsNWidgets(2));
        expect(find.semantics.byLabel('下载安装包，已完成').evaluate(), hasLength(1));
        expect(find.semantics.byLabel('完整性核对，已完成').evaluate(), hasLength(1));
        expect(find.semantics.byLabel('完整性核对，等待中').evaluate(), isEmpty);
        expect(find.text('打开安装包'), findsOneWidget);
        expect(opened, 0);
        expect(t.takeException(), isNull);
      } finally {
        await t.pumpWidget(const SizedBox.shrink());
      }
    });
  }

  testWidgets('超大字窄卡：长耗时和恢复操作能换行，失败有明确状态，按钮均可达', (t) async {
    var retries = 0;
    var copies = 0;
    await t.pumpWidget(
      _app(
        SingleChildScrollView(
          child: SizedBox(
            width: 172,
            child: QfStageLoading(
              palette: _palette,
              stages: const [
                QfStage('下载更新内容', QfStageState.active, elapsedSeconds: 183.5),
                QfStage('核对失败的项目', QfStageState.failed, elapsedSeconds: 99),
              ],
              onRetry: () => retries++,
              onCopyLog: () => copies++,
            ),
          ),
        ),
        reduced: true,
        scale: 2,
      ),
    );
    expect(t.takeException(), isNull);
    final busy = find.semantics
        .byLabel('下载更新内容，进行中')
        .evaluate()
        .single
        .getSemanticsData();
    expect(busy.value, '已用 183.5 秒');
    expect(busy.flagsCollection.isLiveRegion, isFalse);
    final failed = find.semantics
        .byLabel('核对失败的项目，失败')
        .evaluate()
        .single
        .getSemanticsData();
    expect(failed.value, isEmpty);
    expect(failed.flagsCollection.isLiveRegion, isTrue);
    for (final label in ['重试', '复制日志']) {
      final action = find.text(label);
      await t.ensureVisible(action);
      await t.pumpAndSettle();
      expect(action.hitTestable(), findsOneWidget);
      await t.tap(action);
      await t.pump();
    }
    expect((retries, copies), (1, 1));
  });

  testWidgets('超限百分比、非法耗时不应显示为真实进度，合法的 0% 要保留', (t) async {
    for (final (percent, elapsed) in [
      (-1, double.nan),
      (101, double.infinity),
      (0, -0.2),
    ]) {
      await t.pumpWidget(
        _app(
          QfStageLoading(
            palette: _palette,
            percent: percent,
            stages: [
              QfStage('示例', QfStageState.active, elapsedSeconds: elapsed),
            ],
          ),
          reduced: true,
        ),
      );
      expect(find.textContaining(RegExp('NaN|Infinity|-0.2 s')), findsNothing);
      expect(
        find.text('$percent%'),
        percent == 0 ? findsOneWidget : findsNothing,
      );
      expect(find.text('—'), percent == 0 ? findsNothing : findsOneWidget);
      expect(t.takeException(), isNull);
    }
  });
}
