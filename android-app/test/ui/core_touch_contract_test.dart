import 'dart:async';
import 'dart:ui' show SemanticsAction;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/services.dart';
import 'package:qfremote/data/repositories/device_repository.dart';
import 'package:qfremote/data/services/device_list_fetcher.dart';
import 'package:qfremote/ui/core/widgets.dart';
import 'package:qfremote/ui/features/devices/device_list_screen.dart';
import 'package:qfremote/ui/overlays.dart';
import 'package:qfremote/ui/theme.dart';

Future<void> _mount(
  WidgetTester t,
  Widget child, {
  QfThemeMode mode = QfThemeMode.light,
  double scale = 1,
  Size size = const Size(320, 480),
  bool compact = false,
}) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = size;
  addTearDown(t.view.reset);
  final theme = mode == QfThemeMode.dark ? QfTheme.dark() : QfTheme.light();
  await t.pumpWidget(
    MaterialApp(
      theme: compact
          ? theme.copyWith(visualDensity: VisualDensity.compact)
          : theme,
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(textScaler: TextScaler.linear(scale)),
        child: child!,
      ),
      home: Scaffold(body: child),
    ),
  );
  await t.pump();
}

void _checkButton(WidgetTester t, String label, {required bool enabled}) {
  final data = t.getSemantics(find.text(label)).getSemanticsData();
  expect(data.flagsCollection.isButton, isTrue);
  expect(data.label, label);
  expect(data.hasAction(SemanticsAction.tap), enabled);
  expect(data.rect.height, greaterThanOrEqualTo(44));
  expect(data.rect.width, greaterThanOrEqualTo(44));
}

class _LocalList implements DeviceListSource {
  var calls = 0;
  var gate = Completer<List<DeviceInfo>>();

  @override
  Future<List<DeviceInfo>> fetchDevices() {
    calls++;
    return gate.future;
  }
}

void main() {
  for (final mode in QfThemeMode.values) {
    for (final primary in [true, false]) {
      final role = primary ? '主按钮' : '次按钮';
      testWidgets('${mode.name} $role：40 视觉、44 命中和语义，边带及中心单次触发', (t) async {
        var calls = 0;
        void press() => calls++;
        await _mount(
          t,
          Center(
            child: SizedBox(
              width: 236,
              child: primary
                  ? QfButton(label: '继续', onPressed: press)
                  : QfOutlinedButton(label: '继续', onPressed: press),
            ),
          ),
          mode: mode,
        );
        final face = find.byType(primary ? FilledButton : OutlinedButton);
        final outer = find.byType(primary ? QfButton : QfOutlinedButton);
        final visual = t.getRect(face);
        final touch = t.getRect(outer);
        debugPrint(
          'core ${mode.name} $role visual=${visual.size} touch=${touch.size}',
        );
        expect(visual.height, 40);
        expect(visual.width, 236);
        expect(touch.size, const Size(236, 44));
        expect(touch.center, visual.center);
        _checkButton(t, '继续', enabled: true);
        for (final y in [touch.top + 1, touch.center.dy, touch.bottom - 1]) {
          final before = calls;
          await t.tapAt(Offset(touch.center.dx, y));
          await t.pump();
          expect(calls, before + 1);
        }
        await t.tapAt(touch.topCenter - const Offset(0, 1));
        expect(calls, 3, reason: '不得抢占相邻控件');
      });

      testWidgets('${mode.name} $role：禁用无触发、不暴露读屏点击动作', (t) async {
        var calls = 0;
        await _mount(
          t,
          Center(
            child: primary
                ? QfButton(
                    label: '保存',
                    enabled: false,
                    onPressed: () => calls++,
                  )
                : const QfOutlinedButton(label: '保存', onPressed: null),
          ),
          mode: mode,
        );
        final box = t.getRect(
          find.byType(primary ? QfButton : QfOutlinedButton),
        );
        for (final y in [box.top + 1, box.center.dy, box.bottom - 1]) {
          await t.tapAt(Offset(box.center.dx, y));
        }
        expect(calls, 0);
        _checkButton(t, '保存', enabled: false);
      });
    }

    testWidgets('${mode.name} 设备空态→失败重试：忙碌反馈与开关同步，边带不重复提交', (t) async {
      final source = _LocalList();
      final services = Services.memory();
      final vm = services.deviceListViewModel(fetcher: source);
      try {
        await _mount(t, DeviceListScreen(viewModel: vm), mode: mode);
        await t.pumpAndSettle();
        for (final retry in [false, true]) {
          final label = retry ? '重试' : '立即同步';
          final working = retry ? '正在重试…' : '正在同步…';
          final index = retry ? 2 : 1;
          final face = find.widgetWithText(OutlinedButton, label);
          final button = find.byType(QfOutlinedButton);
          expect(face, findsOneWidget);
          debugPrint(
            'devices $label visual=${t.getSize(face)} touch=${t.getSize(button)}',
          );
          expect(t.getSize(face).height, 40);
          expect(t.getSize(button).height, 44);
          _checkButton(t, label, enabled: true);
          final area = t.getRect(button);
          await t.tapAt(area.topCenter + const Offset(0, 1));
          await t.pump();
          expect(source.calls, index);
          expect(vm.refreshing, isTrue);
          expect(find.text(working), findsOneWidget);
          expect(
            t.widget<OutlinedButton>(find.byType(OutlinedButton)).onPressed,
            isNull,
          );
          _checkButton(t, working, enabled: false);
          final busy = t.getRect(button);
          await t.tapAt(busy.bottomCenter - const Offset(0, 1));
          await t.tapAt(busy.center);
          expect(source.calls, index);
          final pending = source.gate;
          source.gate = Completer<List<DeviceInfo>>();
          if (retry) {
            pending.complete(const []);
          } else {
            pending.completeError(const DeviceListFetchException('断网'));
          }
          await t.pumpAndSettle();
          expect(vm.refreshing, isFalse);
        }
        expect(find.text('立即同步'), findsOneWidget);
        expect(source.calls, 2);
        expect(t.takeException(), isNull);
      } finally {
        await t.pumpWidget(const SizedBox.shrink());
        vm.dispose();
        await services.dispose();
      }
    });

    testWidgets('${mode.name} 离线主操作与启动次操作使用共享组件，保留目录色', (t) async {
      final palette = QfPalette(
        mode,
        catalogId: mode == QfThemeMode.dark ? 'pro-black-gold' : 'paper',
      );
      var retry = 0;
      var cancel = 0;
      await _mount(
        t,
        OfflineView(
          palette: palette,
          secondsLeft: 0,
          autoRetryStopped: true,
          onRetryNow: () => retry++,
        ),
        mode: mode,
      );
      final primary = find.byType(QfButton);
      expect(primary, findsOneWidget);
      final face = find.widgetWithText(FilledButton, '立即重试');
      expect(
        t.widget<FilledButton>(face).style?.backgroundColor?.resolve({}),
        palette.brand,
      );
      expect(t.getSize(face).height, 40);
      expect(t.getSize(primary).height, 44);
      _checkButton(t, '立即重试', enabled: true);
      await t.tapAt(t.getRect(primary).bottomCenter - const Offset(0, 1));
      expect(retry, 1);
      await _mount(
        t,
        SplashView(
          palette: palette,
          version: '3.0.0',
          onCancelRecovery: () => cancel++,
        ),
        mode: mode,
      );
      final secondary = find.byType(QfOutlinedButton);
      expect(secondary, findsOneWidget);
      final outlined = find.widgetWithText(OutlinedButton, '取消恢复，直接登录');
      expect(
        t.widget<OutlinedButton>(outlined).style?.foregroundColor?.resolve({}),
        palette.onCard,
      );
      expect(t.getSize(outlined).height, 40);
      expect(t.getSize(secondary).height, 44);
      _checkButton(t, '取消恢复，直接登录', enabled: true);
      await t.tapAt(t.getRect(secondary).topCenter + const Offset(0, 1));
      expect(cancel, 1);
      expect(retry, 1);
      expect(t.takeException(), isNull);
    });
  }

  testWidgets('紧凑密度与单字按钮仍有 44×44 命中区，短边不挤压相邻操作', (t) async {
    final calls = <String>[];
    await _mount(
      t,
      Center(
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            QfButton(label: '好', onPressed: () => calls.add('好')),
            QfOutlinedButton(label: '否', onPressed: () => calls.add('否')),
          ],
        ),
      ),
      compact: true,
    );
    for (final primary in [true, false]) {
      final rect = t.getRect(
        find.byType(primary ? QfButton : QfOutlinedButton),
      );
      final visual = t.getRect(
        find.byType(primary ? FilledButton : OutlinedButton),
      );
      expect(visual.height, 40);
      expect(rect.height, 44);
      expect(rect.width, greaterThanOrEqualTo(44));
      await t.tapAt(rect.topLeft + const Offset(1, 1));
      await t.tapAt(rect.bottomRight - const Offset(1, 1));
    }
    expect(calls, ['好', '好', '否', '否']);
  });

  testWidgets('设备页 200%：触发同步后立即报忙，失败再试期间也不可重复按', (t) async {
    final source = _LocalList();
    final services = Services.memory();
    final vm = services.deviceListViewModel(fetcher: source);
    try {
      await _mount(
        t,
        DeviceListScreen(viewModel: vm),
        scale: 2,
        size: const Size(280, 220),
      );
      await t.pumpAndSettle();
      for (final retry in [false, true]) {
        final label = retry ? '重试' : '立即同步';
        final working = retry ? '正在重试…' : '正在同步…';
        final action = find.text(label);
        await t.ensureVisible(action);
        await t.pump();
        expect(action.hitTestable(), findsOneWidget);
        await t.tap(action);
        await t.pump();
        expect(vm.refreshing, isTrue);
        expect(find.text(working), findsOneWidget);
        _checkButton(t, working, enabled: false);
        final pending = source.gate;
        source.gate = Completer<List<DeviceInfo>>();
        if (retry) {
          pending.complete(const []);
        } else {
          pending.completeError(const DeviceListFetchException('断网'));
        }
        await t.pumpAndSettle();
      }
      expect(source.calls, 2);
      expect(vm.refreshing, isFalse);
      expect(find.text('立即同步'), findsOneWidget);
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox.shrink());
      vm.dispose();
      await services.dispose();
    }
  });

  testWidgets('200% 短屏不锁死 40：允许增高换行、可滚动点完整文案', (t) async {
    var calls = 0;
    const label = '取消恢复，直接登录';
    await _mount(
      t,
      SplashView(
        palette: const QfPalette(QfThemeMode.dark),
        version: '3.0.0',
        onCancelRecovery: () => calls++,
      ),
      mode: QfThemeMode.dark,
      size: const Size(240, 160),
      scale: 2,
    );
    final control = find.byType(QfOutlinedButton);
    expect(control, findsOneWidget);
    final face = find.widgetWithText(OutlinedButton, label);
    final text = find.text(label);
    expect(MediaQuery.textScalerOf(t.element(text)).scale(14), 28);
    expect(t.getSize(face).height, greaterThan(40));
    expect(
      t.getSize(control).height,
      greaterThanOrEqualTo(t.getSize(face).height),
    );
    expect(t.widget<Text>(text).maxLines, isNull);
    expect(t.widget<Text>(text).overflow, isNot(TextOverflow.ellipsis));
    await t.ensureVisible(control);
    await t.pump();
    expect(text.hitTestable(), findsOneWidget);
    await t.tap(text);
    expect(calls, 1);
    expect(t.takeException(), isNull);
  });
}
