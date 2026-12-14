import 'dart:ui' show SemanticsAction, Tristate;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/session_perf.dart';
import 'package:qfremote/services/settings.dart';
import 'package:qfremote/ui/session_tools.dart';
import 'package:qfremote/ui/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

Finder get _ball => find.byTooltip('会话工具');

class _Scene {
  final events = <Object>[];
  final key = GlobalKey<QfSessionToolsState>();
  final epoch = ValueNotifier(0);
  late QfSettings settings;

  Future<void> mount(
    WidgetTester t, {
    Size size = const Size(360, 660),
    double scale = 1,
    bool ime = false,
  }) async {
    SharedPreferences.setMockInitialValues({});
    settings = await QfSettings.load();
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = size;
    addTearDown(t.view.reset);
    addTearDown(epoch.dispose);
    await t.pumpWidget(
      MaterialApp(
        theme: QfTheme.dark(),
        home: Scaffold(
          body: Stack(
            fit: StackFit.expand,
            children: [
              Listener(
                behavior: HitTestBehavior.opaque,
                onPointerDown: (_) => events.add('behind'),
              ),
              Builder(
                builder: (context) => MediaQuery(
                  data: MediaQuery.of(context).copyWith(
                    disableAnimations: true,
                    systemGestureInsets: const EdgeInsets.fromLTRB(
                      12,
                      0,
                      16,
                      18,
                    ),
                    textScaler: TextScaler.linear(scale),
                  ),
                  child: ValueListenableBuilder<int>(
                    valueListenable: epoch,
                    builder: (_, value, _) => QfSessionTools(
                      key: key,
                      displayEpoch: value,
                      palette: const QfPalette(
                        QfThemeMode.dark,
                        catalogId: 'pro-black-gold',
                      ),
                      perf: SessionPerfTracker(),
                      fullscreen: false,
                      initialDock: settings.sessionToolDock,
                      onDock: (right, y) {
                        events.add((right, y));
                        settings.setSessionToolDock(right, y);
                      },
                      onFullscreen: () => events.add('full'),
                      onLeave: () => events.add('leave'),
                      onSampling: () => events.add('sample'),
                      onHideKeyboard: ime ? () => events.add('hide') : null,
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
  }
}

Future<void> _press(WidgetTester t, Finder target) async {
  expect(target, findsOneWidget);
  await t.ensureVisible(target);
  await t.pumpAndSettle();
  await t.tap(target);
  await t.pumpAndSettle();
  expect(t.takeException(), isNull);
}

Future<void> _positions(WidgetTester t) async {
  await _press(t, _ball);
  await _press(t, find.text('移动工具球'));
  expect(find.text('工具球位置'), findsOneWidget);
}

void main() {
  testWidgets('免拖动：六个落点使用安全区内的左右边与相对高度，复用设备偏好', (t) async {
    final s = _Scene();
    await s.mount(t);
    for (final (label, right, y) in [
      ('左上', false, 0.0),
      ('右上', true, 0.0),
      ('左中', false, .5),
      ('右中', true, .5),
      ('左下', false, 1.0),
      ('右下', true, 1.0),
    ]) {
      await _positions(t);
      final count = s.events.length;
      await _press(t, find.text(label));
      expect(s.events.length, count + 1);
      expect(s.events.last, (right, y));
      final box = t.getRect(_ball);
      expect(box.size, const Size.square(48));
      expect(right ? 360 - box.right : box.left, right ? 24 : 20);
      expect(box.top, 8 + y * (660 - 8 - 26 - 48));
      expect((await QfSettings.load()).sessionToolDock, (
        right: right,
        fraction: y,
      ));
    }
    expect((await SharedPreferences.getInstance()).getKeys(), {
      'session_tool_dock_v1',
    });
  });

  testWidgets('读屏：提示免拖动路径，按钮可用，只有确切落点标为选中，重复选择不重写', (t) async {
    final s = _Scene();
    await s.mount(t);
    final trigger = t.getSemantics(_ball).getSemanticsData();
    expect(trigger.hint, contains('移动工具球'));
    expect(trigger.flagsCollection.isButton, isTrue);
    expect(trigger.hasAction(SemanticsAction.tap), isTrue);
    await _positions(t);
    final left = find.text('左中');
    final node = t.getSemantics(left).getSemanticsData();
    expect(node.flagsCollection.isButton, isTrue);
    expect(node.hasAction(SemanticsAction.tap), isTrue);
    expect(node.rect.height, greaterThanOrEqualTo(48));
    expect(node.rect.width, greaterThanOrEqualTo(48));
    expect(
      t
          .getSemantics(find.text('右中'))
          .getSemanticsData()
          .flagsCollection
          .isSelected,
      Tristate.isFalse,
    );
    t.semantics.tap(find.semantics.byLabel('左中'));
    await t.pumpAndSettle();
    expect(s.events, [(false, .5)]);
    await _positions(t);
    expect(
      t.getSemantics(left).getSemanticsData().flagsCollection.isSelected,
      Tristate.isTrue,
    );
    await _press(t, left);
    expect(_ball, findsOneWidget);
    expect(s.events, [(false, .5)]);
  });

  testWidgets('只用键盘：Tab / Enter 选择位置后焦点归球，不触发旁边的会话动作', (t) async {
    final s = _Scene();
    await s.mount(t);
    Future<void> key(LogicalKeyboardKey key) async {
      await t.sendKeyEvent(key);
      await t.pumpAndSettle();
    }

    await key(LogicalKeyboardKey.tab);
    expect(FocusManager.instance.primaryFocus?.debugLabel, 'session tools');
    await key(LogicalKeyboardKey.enter);
    for (final label in ['移动工具球', '左下']) {
      final target = find.text(label);
      expect(target, findsOneWidget);
      for (var i = 0; i < 10 && !Focus.of(t.element(target)).hasFocus; i++) {
        await key(LogicalKeyboardKey.tab);
      }
      expect(Focus.of(t.element(target)).hasFocus, isTrue);
      await key(LogicalKeyboardKey.enter);
    }
    expect(s.events, [(false, 1.0)]);
    expect(FocusManager.instance.primaryFocus?.debugLabel, 'session tools');
  });

  testWidgets('系统返回、点遮罩及切换会话均放弃选位，旧控件不移动新球', (t) async {
    final s = _Scene();
    await s.mount(t);
    final old = t.getRect(_ball);
    await _positions(t);
    s.key.currentState!.handleBack();
    await t.pumpAndSettle();
    expect(find.text('移动工具球'), findsOneWidget);
    await _press(t, find.text('移动工具球'));
    await t.tapAt(const Offset(20, 20));
    await t.pumpAndSettle();
    expect(t.getRect(_ball), old);
    await _positions(t);
    final lateTap = t
        .widget<InkWell>(find.widgetWithText(InkWell, '左上'))
        .onTap!;
    await t.sendKeyEvent(LogicalKeyboardKey.escape);
    await t.pumpAndSettle();
    await _positions(t);
    lateTap();
    await t.pumpAndSettle();
    expect(find.text('工具球位置'), findsOneWidget);
    final priorSession = t
        .widget<InkWell>(find.widgetWithText(InkWell, '右上'))
        .onTap!;
    s.epoch.value++;
    await t.pumpAndSettle();
    await _positions(t);
    priorSession();
    await t.pumpAndSettle();
    expect(find.text('工具球位置'), findsOneWidget);
    await _press(t, find.text('返回工具'));
    await _press(t, find.byTooltip('关闭会话工具'));
    expect(t.getRect(_ball), old);
    expect(s.events, isEmpty);
  });

  testWidgets('窄屏横屏与 200% 字号：能选末行，旋转后保留位置，不干预软键盘', (t) async {
    final s = _Scene();
    await s.mount(t, size: const Size(240, 430), scale: 2, ime: true);
    await _positions(t);
    t.view.physicalSize = const Size(510, 180);
    await t.pumpAndSettle();
    await _press(t, find.text('左下'));
    expect(t.getRect(_ball).bottomLeft, const Offset(20, 154));
    t.view.physicalSize = const Size(240, 430);
    await t.pumpAndSettle();
    expect(t.getRect(_ball).bottomLeft, const Offset(20, 404));
    expect(s.events, [(false, 1.0)]);
    expect(t.takeException(), isNull);
  });
}
