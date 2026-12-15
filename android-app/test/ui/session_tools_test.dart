import 'dart:async';
import 'dart:convert';
import 'dart:ui' show PointerDeviceKind;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/session_perf.dart';
import 'package:qfremote/core/session_stage.dart';
import 'package:qfremote/services/settings.dart';
import 'package:qfremote/ui/core/adaptive.dart';
import 'package:qfremote/ui/session_tools.dart';
import 'package:qfremote/ui/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _Fixture {
  final key = GlobalKey<QfSessionToolsState>();
  final history = NavHistoryController();
  final perf = SessionPerfTracker();
  final events = <String>[];
  bool fullscreen = false;
  double ime = 0;
  late StateSetter update;
  final palette = const QfPalette(QfThemeMode.dark);

  Future<void> mount(
    WidgetTester t, {
    Size size = const Size(320, 600),
    bool reduced = false,
    double scale = 1,
  }) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = size;
    history.push('home');
    history.push('devices');
    addTearDown(t.view.reset);
    addTearDown(history.dispose);
    await t.pumpWidget(
      MaterialApp(
        theme: QfTheme.dark(),
        home: StatefulBuilder(
          builder: (context, setState) {
            update = setState;
            return MediaQuery(
              data: MediaQuery.of(context).copyWith(
                viewInsets: EdgeInsets.only(bottom: ime),
                systemGestureInsets: const EdgeInsets.fromLTRB(16, 0, 20, 14),
                disableAnimations: reduced,
                textScaler: TextScaler.linear(scale),
              ),
              child: SystemBackGate(
                history: history,
                onIntercept: () => key.currentState?.handleBack() ?? false,
                child: Scaffold(
                  body: Stack(
                    fit: StackFit.expand,
                    children: [
                      Listener(
                        behavior: HitTestBehavior.opaque,
                        onPointerDown: (event) => events.add(event.kind.name),
                        child: const SizedBox.expand(),
                      ),
                      QfSessionTools(
                        key: key,
                        palette: palette,
                        perf: perf,
                        fullscreen: fullscreen,
                        initialDock: (right: true, fraction: .36),
                        onDock: (side, y) => events.add('dock:$side:$y'),
                        onSampling: () => update(() {
                          perf.quality = perf.quality == SessionQuality.low
                              ? SessionQuality.normal
                              : SessionQuality.low;
                          events.add('sampling');
                        }),
                        onFullscreen: () => update(() {
                          fullscreen = !fullscreen;
                          events.add('full:$fullscreen');
                        }),
                        onHideKeyboard: ime == 0
                            ? null
                            : () => update(() {
                                ime = 0;
                                events.add('hide');
                              }),
                        onLeave: () => events.add('leave'),
                      ),
                    ],
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
    await t.pumpAndSettle();
  }
}

Finder get _ball => find.byTooltip('会话工具');
Future<void> _press(WidgetTester t, Finder target) async {
  await t.ensureVisible(target);
  await t.pumpAndSettle();
  await t.tap(target);
  await t.pumpAndSettle();
  expect(t.takeException(), isNull);
}

String _sample(int frames) => jsonEncode({
  'frameExists': true,
  'frameReady': true,
  'winReady': true,
  'sessState': 'connected',
  'deskStatus': 'Connected',
  'canvasW': 320,
  'canvasH': 180,
  'rafCount': frames,
  'sampleMs': 1000,
});

void main() {
  test('探针：1s、2s 和非整数秒换算相同；缺拍、首拍和陈旧样本未测量', () {
    for (final sample in [(60, 1000), (120, 2000), (81, 1350)]) {
      final reading = SessionProbeReading.parse(
        '{"rafCount":${sample.$1},"sampleMs":${sample.$2}}',
      )!;
      expect(reading.fps, 60);
    }
    for (final json in [
      '{}',
      '{"fps":120}',
      '{"sampleMs":0,"rafCount":5}',
      '{"sampleMs":6000,"rafCount":600}',
    ]) {
      expect(SessionProbeReading.parse(json)!.fps, isNull);
    }
    final perf = SessionPerfTracker()
      ..recordProbe(fps: 60)
      ..recordProbe(rttMs: 16);
    expect(perf.hudText(), contains('WebView 渲染估算：未测量'));
    expect(perf.hudText(), contains('输入→回显延迟：未测量'));
  });

  test('探针不拼接前一拍：耗时缺失或非法时不复用旧值，合法零值保留', () {
    final perf = SessionPerfTracker()..recordProbe(fps: 61, rttMs: 23);
    perf.recordProbe(fps: 45);
    expect(perf.lastProbeRttMs, isNull);
    expect(perf.lastFps, 45);
    perf.recordProbe(fps: 0, rttMs: 0);
    expect(perf.hudText(), contains('0 fps'));
    expect(perf.hudText(), contains('0 ms'));
    perf.recordProbe(fps: -1, rttMs: -1);
    expect(perf.lastProbeRttMs, isNull);
    expect(perf.lastFps, isNull);
  });

  testWidgets('工具球切换采样档后，抽屉和诊断不沿用旧档的数值', (t) async {
    final f = _Fixture();
    await f.mount(t, size: const Size(580, 198), scale: 2);
    f.perf.recordProbe(fps: 53, rttMs: 34);
    await _press(t, _ball);
    expect(find.textContaining('53 fps'), findsOneWidget);
    await _press(t, find.text('降低探针采样频率'));
    await _press(t, _ball);
    expect(find.textContaining('53 fps'), findsNothing);
    expect(find.textContaining('34 ms'), findsNothing);
    expect(find.textContaining('探针采样：降采样'), findsOneWidget);
    expect(f.perf.diagnosticsLine(), contains('页面探针耗时：未测量'));
    expect(f.events, ['sampling']);
    f.update(() => f.perf.recordProbe(fps: 47, rttMs: 24));
    await t.pumpAndSettle();
    expect(find.textContaining('47 fps'), findsOneWidget);
    await _press(t, find.text('恢复标准采样'));
    await _press(t, _ball);
    expect(find.textContaining('47 fps'), findsNothing);
    expect(find.textContaining('24 ms'), findsNothing);
    expect(f.perf.diagnosticsLine(), contains('探针采样：标准采样'));
    expect(f.events, ['sampling', 'sampling']);
  });

  testWidgets('抽屉超时撤回旧数，迟到回执丢弃，首拍重建基准，次拍再显示帧率', (t) async {
    final f = _Fixture();
    await f.mount(t, size: const Size(320, 560), scale: 1.8);
    f.perf.recordProbe(fps: 56, rttMs: 32);
    await _press(t, _ball);
    expect(find.textContaining('56 fps'), findsOneWidget);
    final pending = Completer<Object?>();
    var calls = 0;
    Future<bool> tick(Future<Object?> response) async {
      final changed = await f.perf.sample(
        current: () => true,
        evaluate: (source) {
          expect(source, kSessionStateJs);
          calls++;
          return response;
        },
      );
      if (changed) f.update(() {});
      return changed;
    }

    final wait = tick(pending.future);
    await t.pump(const Duration(seconds: 2));
    expect(await tick(Future.value(_sample(90))), isFalse);
    expect(calls, 1);
    await t.pump(const Duration(seconds: 3));
    expect(await wait, isTrue);
    await t.pumpAndSettle();
    expect(find.textContaining('本次页面探针超时'), findsOneWidget);
    expect(find.textContaining('56 fps'), findsNothing);
    expect(find.textContaining('32 ms'), findsNothing);
    expect(f.perf.diagnosticsLine(), contains('WebView 渲染估算：未测量'));
    expect(f.perf.diagnosticsLine(), contains('页面探针耗时：未测量'));
    expect(await tick(Future.value(_sample(66))), isTrue);
    await t.pumpAndSettle();
    expect(find.textContaining('本次页面探针超时'), findsNothing);
    expect(find.textContaining('66 fps'), findsNothing);
    expect(f.perf.lastProbeRttMs, isNotNull);
    expect(await tick(Future.value(jsonEncode(_sample(47)))), isTrue);
    pending.complete(_sample(73));
    await t.pumpAndSettle();
    expect(find.textContaining('47 fps'), findsOneWidget);
    expect(find.textContaining('73 fps'), findsNothing);
    expect(f.perf.diagnosticsLine(), contains('输入→回显延迟：未测量'));
    expect(f.events, isEmpty);
    await _press(t, find.byTooltip('关闭会话工具'));
  });

  test('失效视图或换档不会把旧探针写回或释放新拍', () async {
    final p = SessionPerfTracker();
    var calls = 0;
    var active = false;
    Future<bool> tick(Future<Object?> response) => p.sample(
      current: () => active,
      evaluate: (_) {
        calls++;
        return response;
      },
    );
    expect(await tick(Future.value(null)), isFalse);
    expect(calls, 0);
    active = true;
    final first = Completer<Object?>();
    final old = tick(first.future);
    p.reset();
    final second = Completer<Object?>();
    final fresh = tick(second.future);
    first.completeError(StateError('old view'));
    expect(await old, isFalse);
    expect(await tick(Future.value(null)), isFalse);
    expect(calls, 2);
    second.complete(_sample(58));
    expect(await fresh, isTrue);
    expect(p.lastFps, isNull);
    expect(p.lastProbeRttMs, isNotNull);
    expect(await tick(Future.value(_sample(44))), isTrue);
    expect(p.lastFps, 44);
    final third = Completer<Object?>();
    final hidden = tick(third.future);
    active = false;
    third.complete(_sample(46));
    expect(await hidden, isFalse);
    expect(p.lastFps, isNull);
    expect(p.lastProbeRttMs, isNull);
    active = true;
    final fourth = Completer<Object?>();
    final beforeChange = tick(fourth.future);
    p.quality = SessionQuality.low;
    fourth.complete(_sample(60));
    expect(await beforeChange, isFalse);
    expect(p.lastProbeRttMs, isNull);
    expect(p.probeIntervalSec, 2);
  });

  test('拒绝畸形页面读数和异常；诊断不复制平台异常，真零帧有效', () async {
    final p = SessionPerfTracker();
    for (final raw in [
      null,
      7,
      'oops',
      '{}',
      '{"rafCount":30,"sampleMs":1000}',
      _sample(51).replaceFirst('"frameReady":true', '"frameReady":1'),
    ]) {
      p.recordProbe(fps: 41, rttMs: 25);
      expect(
        await p.sample(current: () => true, evaluate: (_) async => raw),
        isTrue,
      );
      expect(p.lastProbeRttMs, isNull);
      expect(p.lastFps, isNull);
      expect(p.diagnosticsLine(), contains('本次页面探针无有效结果'));
    }
    expect(
      await p.sample(
        current: () => true,
        evaluate: (_) => throw StateError('platform detail'),
      ),
      isTrue,
    );
    expect(p.diagnosticsLine(), isNot(contains('platform detail')));
    for (final frames in [20, 0]) {
      await p.sample(
        current: () => true,
        evaluate: (_) async => _sample(frames),
      );
    }
    expect(p.lastFps, 0);
    expect(p.diagnosticsLine(), contains('渲染估算：0 fps'));
    expect(p.diagnosticsLine(), isNot(contains('无有效结果')));
  });

  test('设备只保存工具球相对位置，跨实例恢复，坏值回落', () async {
    SharedPreferences.setMockInitialValues({'session_tool_dock_v1': 'L:NaN'});
    final s = await QfSettings.load();
    expect(s.sessionToolDock, (right: true, fraction: .36));
    await s.setSessionToolDock(false, .742);
    expect((await QfSettings.load()).sessionToolDock, (
      right: false,
      fraction: .742,
    ));
    await s.setSessionToolDock(true, double.nan);
    expect(s.sessionToolDock.right, isFalse);
    await s.setSessionToolDock(true, 2);
    expect(s.sessionToolDock.fraction, 1);
    expect((await SharedPreferences.getInstance()).getKeys(), {
      'session_tool_dock_v1',
    });
  });

  testWidgets('工具球外透传鼠标和触摸；抽屉打开时点空白只收起，不误点后方', (t) async {
    final f = _Fixture();
    await f.mount(t, size: const Size(840, 390));
    final target = t.getRect(_ball);
    expect(target.size, const Size.square(48));
    expect(target.right, lessThanOrEqualTo(840 - 20 - 8));
    await t.tapAt(const Offset(120, 150));
    await t.tapAt(const Offset(240, 150), kind: PointerDeviceKind.mouse);
    expect(f.events, ['touch', 'mouse']);
    await _press(t, _ball);
    expect(t.getTopLeft(find.text('会话工具')).dx, greaterThan(420));
    await t.tapAt(const Offset(120, 150));
    await t.pumpAndSettle();
    expect(_ball, findsOneWidget);
    expect(f.events, ['touch', 'mouse']);
  });

  for (final reduced in [false, true]) {
    testWidgets('吸边、拖拽不触发点击、旋转保留相对位置；减弱动画=$reduced', (t) async {
      final f = _Fixture();
      await f.mount(t, reduced: reduced);
      await t.drag(_ball, const Offset(-206, 210));
      await t.pumpAndSettle();
      expect(f.events, hasLength(1));
      expect(f.events.single, startsWith('dock:false'));
      expect(find.text('退出会话'), findsNothing);
      expect(t.getTopLeft(_ball).dx, closeTo(24, .1));
      final motion = t.widget<AnimatedAlign>(
        find.descendant(
          of: find.byType(QfSessionTools),
          matching: find.byType(AnimatedAlign),
        ),
      );
      expect(motion.duration == Duration.zero, reduced);
      t.view.physicalSize = const Size(760, 300);
      await t.pumpAndSettle();
      final rect = t.getRect(_ball);
      expect(rect.left, closeTo(24, .1));
      expect(rect.center.dy, greaterThan(150));
      expect(rect.bottom, lessThanOrEqualTo(300 - 22));
      await _press(t, _ball);
      expect(t.getTopLeft(find.text('会话工具')).dx, lessThan(350));
      await _press(t, find.byTooltip('关闭会话工具'));
      expect(_ball, findsOneWidget);
    });
  }

  testWidgets('短横屏和 2 倍字号：可滚动至全部指令；只切采样，不谎报画质', (t) async {
    final f = _Fixture();
    await f.mount(t, size: const Size(600, 188), scale: 2);
    f.perf.recordProbe(fps: 55, rttMs: 21);
    await _press(t, _ball);
    expect(find.textContaining('WebView 渲染估算：55 fps'), findsOneWidget);
    expect(find.textContaining('画质'), findsNothing);
    await _press(t, find.text('降低探针采样频率'));
    expect(f.perf.probeIntervalSec, 2);
    expect(f.events, ['sampling']);
    await _press(t, _ball);
    await _press(t, find.text('恢复标准采样'));
    expect(f.perf.probeIntervalSec, 1);
    expect(f.events, ['sampling', 'sampling']);
  });

  testWidgets('窄屏软键盘避让及返回分层：先抽屉、输入法、全屏，再确认退出；不改历史', (t) async {
    final f = _Fixture();
    await f.mount(t, size: const Size(300, 580), scale: 1.6);
    await _press(t, _ball);
    await _press(t, find.text('全屏显示'));
    f.update(() {
      f.ime = 325;
    });
    await t.pumpAndSettle();
    expect(t.getRect(_ball).bottom, lessThanOrEqualTo(255));
    await _press(t, _ball);
    expect(find.text('收起系统键盘'), findsOneWidget);
    Future<void> back() async {
      await t.binding.handlePopRoute();
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(f.history.current, 'devices');
    }

    await back();
    expect(f.events, ['full:true']);
    await back();
    expect(f.events, ['full:true', 'hide']);
    await back();
    expect(f.events, ['full:true', 'hide', 'full:false']);
    await back();
    expect(find.text('退出当前会话？'), findsOneWidget);
    await _press(t, find.text('继续会话'));
    expect(f.events.contains('leave'), isFalse);
    await _press(t, _ball);
    await _press(t, find.text('退出会话'));
    await _press(t, find.text('退出并返回设备'));
    expect(f.events.where((e) => e == 'leave'), hasLength(1));
  });

  for (final method in ['关闭按钮', '遮罩', 'Esc', '系统返回']) {
    testWidgets('软键盘展开时：$method 只关抽屉，焦点回到工具球', (t) async {
      final f = _Fixture()..ime = 220;
      await f.mount(t);
      // 模拟原生 WebView 已弹起输入法，观察 Flutter 的键盘通道和隐藏回调。
      await SystemChannels.textInput.invokeMethod<void>('TextInput.show');
      expect(t.testTextInput.isVisible, isTrue);
      await _press(t, _ball);
      final openedFocus = FocusManager.instance.primaryFocus?.debugLabel;
      expect(find.text('收起系统键盘'), findsOneWidget);
      switch (method) {
        case '关闭按钮':
          await _press(t, find.byTooltip('关闭会话工具'));
        case '遮罩':
          await t.tapAt(const Offset(4, 4));
        case 'Esc':
          await t.sendKeyEvent(LogicalKeyboardKey.escape);
        case '系统返回':
          await t.binding.handlePopRoute();
      }
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(_ball, findsOneWidget);
      expect(f.events, isEmpty);
      expect(f.ime, 220);
      expect(t.testTextInput.isVisible, isTrue);
      expect(FocusManager.instance.primaryFocus?.debugLabel, 'session tools');
      expect(openedFocus, 'close session tools');
    });
  }

  testWidgets('抽屉键盘焦点、Esc 只收起、后台清除悬挂退出动作', (t) async {
    final f = _Fixture();
    await f.mount(t);
    await _press(t, _ball);
    expect(
      FocusManager.instance.primaryFocus?.debugLabel,
      'close session tools',
    );
    await t.sendKeyEvent(LogicalKeyboardKey.escape);
    await t.pumpAndSettle();
    expect(_ball, findsOneWidget);
    expect(FocusManager.instance.primaryFocus?.debugLabel, 'session tools');
    await _press(t, _ball);
    await _press(t, find.text('退出会话'));
    f.key.currentState!.dismiss();
    await t.pumpAndSettle();
    expect(_ball, findsOneWidget);
    expect(f.events, isEmpty);
  });
}
