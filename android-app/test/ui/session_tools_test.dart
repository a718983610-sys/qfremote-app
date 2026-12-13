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

  testWidgets('退出确认：按下后已收起，重绘前松手不能提交旧动作', (t) async {
    final f = _Fixture();
    await f.mount(t);
    await _press(t, _ball);
    await _press(t, find.text('退出会话'));
    final leave = find.text('退出并返回设备');
    final touch = await t.startGesture(t.getCenter(leave));
    f.key.currentState!.dismiss();
    // 不 pump：原按钮仍在旧帧，模拟系统打断与抬手相邻到达。
    await touch.up();
    await t.pumpAndSettle();
    expect(f.events, isEmpty);
    expect(_ball, findsOneWidget);
  });

  testWidgets('同帧重复点击退出确认，只准结束一次', (t) async {
    final f = _Fixture();
    await f.mount(t);
    await _press(t, _ball);
    await _press(t, find.text('退出会话'));
    final leave = find.text('退出并返回设备');
    await t.tap(leave);
    await t.tap(leave);
    await t.pumpAndSettle();
    expect(f.events, ['leave']);
  });

  testWidgets('失焦后取消未决操作，恢复时只接收新手势', (t) async {
    final f = _Fixture();
    await f.mount(t);
    await _press(t, _ball);
    await _press(t, find.text('退出会话'));
    final touch = await t.startGesture(t.getCenter(find.text('退出并返回设备')));
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await touch.up();
    await t.pumpAndSettle();
    expect(f.events, isEmpty);
    expect(_ball, findsOneWidget);
    await _press(t, _ball);
    await _press(t, find.text('退出会话'));
    await _press(t, find.text('退出并返回设备'));
    expect(f.events, ['leave']);
  });

  testWidgets('工具球按住时失焦，回前台松开不展开旧面板', (t) async {
    final f = _Fixture();
    await f.mount(t);
    final touch = await t.startGesture(t.getCenter(_ball));
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await touch.up();
    await t.pumpAndSettle();
    expect(_ball, findsOneWidget);
    expect(find.text('退出会话'), findsNothing);
    expect(f.events, isEmpty);
    await _press(t, _ball);
    expect(find.text('退出会话'), findsOneWidget);
  });

  testWidgets('小屏 2 倍字号：退出确认可读、可取消、保持会话', (t) async {
    final f = _Fixture();
    await f.mount(t, size: const Size(280, 360), scale: 2, reduced: true);
    await _press(t, _ball);
    await _press(t, find.text('退出会话'));
    final title = find.text('退出当前会话？');
    expect(MediaQuery.textScalerOf(t.element(title)).scale(16), 32);
    final cancel = find.byTooltip('取消退出');
    expect(cancel, findsOneWidget);
    expect(t.getSize(cancel), const Size.square(48));
    expect(t.getRect(title).overlaps(t.getRect(cancel)), isFalse);
    expect(t.getRect(cancel).right, lessThanOrEqualTo(280 - 20 - 8));
    await _press(t, cancel);
    expect(_ball, findsOneWidget);
    expect(f.events, isEmpty);
    await _press(t, _ball);
    await _press(t, find.text('退出会话'));
    final keep = find.text('继续会话');
    final row = find.ancestor(of: keep, matching: find.byType(InkWell)).first;
    expect(t.getSize(row).height, greaterThanOrEqualTo(48));
    await _press(t, keep);
    expect(f.events, isEmpty);
    expect(_ball, findsOneWidget);
  });

  testWidgets('收起后同帧失焦：恢复时旧的焦点回调不能抢焦', (t) async {
    final f = _Fixture();
    await f.mount(t);
    await _press(t, _ball);
    await t.tap(find.byTooltip('关闭会话工具'));
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pumpAndSettle();
    expect(_ball, findsOneWidget);
    expect(
      FocusManager.instance.primaryFocus?.debugLabel,
      isNot('session tools'),
    );
    expect(f.events, isEmpty);
  });
}
