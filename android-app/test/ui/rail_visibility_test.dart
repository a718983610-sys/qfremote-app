import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/slot_nav.dart';
import 'package:qfremote/ui/adaptive_shell.dart';
import 'package:qfremote/ui/core/adaptive.dart';
import 'package:qfremote/ui/frame.dart';
import 'package:qfremote/ui/theme.dart';

class _Scene {
  final history = NavHistoryController();
  final visits = <(AppSlot, bool)>[];
  final focus = FocusNode();
  final scroll = ScrollController();
  late StateSetter change;
  AppSlot active = AppSlot.me;
  bool full = false;
  double scale = 2;
  double covered = 0;

  void select(AppSlot next, {bool recordHistory = true}) {
    visits.add((next, recordHistory));
    if (recordHistory) {
      recordSlotVisit(history, from: active.name, to: next.name);
    }
    change(() => active = next);
  }

  Future<void> mount(WidgetTester t, Size size) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = size;
    addTearDown(t.view.reset);
    addTearDown(history.dispose);
    addTearDown(focus.dispose);
    addTearDown(scroll.dispose);
    history.push('home');
    history.push('me');
    const palette = QfPalette(QfThemeMode.light);
    await t.pumpWidget(
      MaterialApp(
        theme: QfTheme.light(),
        home: Scaffold(
          body: StatefulBuilder(
            builder: (context, setState) {
              change = setState;
              final kind = layoutKindForWidth(MediaQuery.sizeOf(context).width);
              return MediaQuery(
                data: MediaQuery.of(
                  context,
                ).copyWith(textScaler: TextScaler.linear(scale)),
                child: SystemBackGate(
                  history: history,
                  child: Padding(
                    padding: EdgeInsets.only(bottom: covered),
                    child: QfAdaptiveShell(
                      kind: kind,
                      form: resolvePageForm(kind, inSession: full),
                      history: history,
                      active: active,
                      onSelect: select,
                      palette: palette,
                      chromeVisible: true,
                      header: const SizedBox(height: 36),
                      content: Focus(
                        focusNode: focus,
                        child: ListView(
                          controller: scroll,
                          children: const [SizedBox(height: 1500)],
                        ),
                      ),
                      tabBar: QfTabBar(
                        palette: palette,
                        active: active,
                        onSelect: select,
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
  }
}

Finder get _rail => find.byType(NavigationRail);

void _visible(WidgetTester t, IconData glyph, String text) {
  final viewport = t.getRect(
    find.descendant(of: _rail, matching: find.byType(SingleChildScrollView)),
  );
  final icon = find.byIcon(glyph);
  final label = find.descendant(of: _rail, matching: find.text(text));
  expect(icon.hitTestable(), findsOneWidget);
  expect(label.hitTestable(), findsOneWidget);
  for (final item in [icon, label]) {
    final box = t.getRect(item);
    expect(box.top, greaterThanOrEqualTo(viewport.top - .01));
    expect(box.bottom, lessThanOrEqualTo(viewport.bottom + .01));
  }
  expect(
    t.getSemantics(icon).getSemanticsData().flagsCollection.isSelected,
    Tristate.isTrue,
  );
  expect(t.takeException(), isNull);
}

void main() {
  for (final width in [680.0, 960.0]) {
    testWidgets('短横屏 $width：初入「我的」图标和大字标签均可见、可点', (t) async {
      final s = _Scene();
      await s.mount(t, Size(width, 154));
      _visible(t, Icons.person, '我的');
      expect(s.visits, isEmpty);
      await t.tap(find.byIcon(Icons.person));
      await t.pumpAndSettle();
      expect(s.visits, [(AppSlot.me, true)]);
      expect(s.history.stack, ['home', 'me']);
    });

    testWidgets('短横屏 $width：系统返回和外部切槽只定位侧栏，不抢焦点或滚动正文', (t) async {
      final s = _Scene();
      await s.mount(t, Size(width, 154));
      await t.drag(_rail, const Offset(0, -260));
      await t.pumpAndSettle();
      expect(find.byIcon(Icons.home_outlined).hitTestable(), findsNothing);
      s.scroll.jumpTo(96);
      s.focus.requestFocus();
      await t.pumpAndSettle();
      await t.binding.handlePopRoute();
      await t.pumpAndSettle();
      _visible(t, Icons.home, '首页');
      expect(s.visits, [(AppSlot.home, false)]);
      expect(s.history.stack, ['home']);
      s.select(AppSlot.devices);
      await t.pumpAndSettle();
      _visible(t, Icons.monitor, '设备');
      s.select(AppSlot.me);
      await t.pumpAndSettle();
      _visible(t, Icons.person, '我的');
      expect(s.history.stack, ['home', 'devices', 'me']);
      expect(s.focus.hasPrimaryFocus, isTrue);
      expect(s.scroll.offset, 96);
    });
  }

  testWidgets('高度缩减、手机横转和全屏返回后重定位，无侧栏的槽位不冒选', (t) async {
    final s = _Scene();
    await s.mount(t, const Size(690, 540));
    s.change(() => s.covered = 390);
    await t.pumpAndSettle();
    _visible(t, Icons.person, '我的');
    s.change(() => s.covered = 0);
    t.view.physicalSize = const Size(340, 660);
    await t.pumpAndSettle();
    expect(_rail, findsNothing);
    t.view.physicalSize = const Size(690, 150);
    await t.pumpAndSettle();
    _visible(t, Icons.person, '我的');
    s.change(() => s.full = true);
    await t.pumpAndSettle();
    expect(_rail, findsNothing);
    s.change(() => s.full = false);
    await t.pumpAndSettle();
    _visible(t, Icons.person, '我的');
    for (final slot in [AppSlot.friends, AppSlot.forum]) {
      s.change(() => s.active = slot);
      await t.pumpAndSettle();
      expect(t.widget<NavigationRail>(_rail).selectedIndex, isNull);
    }
    expect(s.visits, isEmpty);
    expect(t.takeException(), isNull);
  });

  testWidgets('用户主动滚动找别的入口时，普通刷新不把侧栏拽回当前页', (t) async {
    final s = _Scene();
    await s.mount(t, const Size(660, 152));
    await t.drag(_rail, const Offset(0, 310));
    await t.pumpAndSettle();
    final initial = t.getTopLeft(find.byIcon(Icons.home_outlined));
    for (var i = 0; i < 3; i++) {
      s.change(() {});
      await t.pumpAndSettle();
    }
    final home = find.byIcon(Icons.home_outlined);
    expect(home.hitTestable(), findsOneWidget);
    expect(t.getTopLeft(home), initial);
    await t.tap(home);
    await t.pumpAndSettle();
    expect(s.visits, [(AppSlot.home, true)]);
    _visible(t, Icons.home, '首页');
  });
}
