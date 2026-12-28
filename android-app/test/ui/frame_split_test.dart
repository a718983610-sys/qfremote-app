import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderParagraph;
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/slot_nav.dart';
import 'package:qfremote/ui/adaptive_shell.dart';
import 'package:qfremote/ui/core/adaptive.dart';
import 'package:qfremote/ui/frame.dart';
import 'package:qfremote/ui/theme.dart';

/// 与主入口一致：外层只吃左右安全区，顶栏/四槽各自吃上下安全区。
Future<List<String>> mount(
  WidgetTester t, {
  required double width,
  double sides = 0,
  double scale = 2,
  bool dark = false,
  bool update = true,
}) async {
  final result = <String>[];
  final p = QfPalette(dark ? QfThemeMode.dark : QfThemeMode.light);
  final safe = EdgeInsets.fromLTRB(sides, 24, sides, 16);
  final history = NavHistoryController();
  addTearDown(history.dispose);
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = Size(width, 600);
  addTearDown(t.view.reset);
  await t.pumpWidget(
    MaterialApp(
      theme: dark ? QfTheme.dark() : QfTheme.light(),
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(
          padding: safe,
          viewPadding: safe,
          textScaler: TextScaler.linear(scale),
        ),
        child: child!,
      ),
      home: Scaffold(
        body: SafeArea(
          top: false,
          bottom: false,
          child: QfAdaptiveShell(
            kind: QfLayoutKind.compact,
            form: QfPageForm.single,
            history: history,
            active: AppSlot.devices,
            onSelect: (slot, {bool recordHistory = true}) =>
                result.add(slot.name),
            palette: p,
            chromeVisible: true,
            header: QfAppHeader(
              palette: p,
              title: '我的设备',
              probeColor: QfPalette.probeOk,
              probeBusy: false,
              hasUpdate: update,
              showAdmin: false,
              onProbeTap: () => result.add('probe'),
              onUpdateTap: () => result.add('update'),
              onMenuAction: result.add,
            ),
            tabBar: QfTabBar(
              palette: p,
              active: AppSlot.devices,
              onSelect: (slot) => result.add(slot.name),
            ),
            content: const ColoredBox(color: Colors.transparent),
          ),
        ),
      ),
    ),
  );
  await t.pumpAndSettle();
  return result;
}

void main() {
  for (final dark in [false, true]) {
    testWidgets('窄分屏按实际可用宽度让位：标题完整，三项热区及菜单均可用 dark=$dark', (t) async {
      final events = await mount(t, width: 280, sides: 24, dark: dark);
      expect(t.takeException(), isNull);
      final title = find.text('我的设备');
      expect(t.renderObject<RenderParagraph>(title).didExceedMaxLines, isFalse);
      expect(t.getSemantics(title).flagsCollection.isHeader, isTrue);
      expect(t.getTopLeft(title).dy, greaterThanOrEqualTo(24));
      expect(find.byType(Image), findsOneWidget);
      for (final label in ['检测服务器连接', '有新版本', '更多']) {
        // Material 3 的 Tooltip 在 40dp 图形内，实际响应区在外层 IconButton。
        final tooltip = find.byTooltip(label);
        final button = label == '检测服务器连接'
            ? tooltip
            : find.ancestor(of: tooltip, matching: find.byType(IconButton));
        final rect = t.getRect(button);
        expect(rect.width, greaterThanOrEqualTo(48));
        expect(rect.height, greaterThanOrEqualTo(48));
        expect(rect.left, greaterThanOrEqualTo(24));
        expect(rect.right, lessThanOrEqualTo(256));
        expect(rect.overlaps(t.getRect(title)), isFalse);
        await t.tap(button);
        await t.pumpAndSettle();
      }
      await t.tap(find.text('论坛'));
      await t.pumpAndSettle();
      expect(events, ['probe', 'update', 'forum']);
      expect(t.takeException(), isNull);
    });

    testWidgets('双行四槽撑高、不侵占手势区，完整点按和选中语义 dark=$dark', (t) async {
      final events = await mount(
        t,
        width: 240,
        sides: 24,
        dark: dark,
        update: false,
      );
      expect(t.takeException(), isNull);
      final nav = find.byType(QfTabBar);
      final selection = t.getSemantics(find.text('设备')).flagsCollection;
      expect(selection.isSelected, Tristate.isTrue);
      for (final label in ['首页', '文件', '设备', '我的']) {
        final text = find.text(label);
        expect(
          t.renderObject<RenderParagraph>(text).didExceedMaxLines,
          isFalse,
        );
        final touch = find.ancestor(of: text, matching: find.byType(InkWell));
        expect(t.getSize(touch).width, greaterThanOrEqualTo(48));
        expect(
          t.getTopLeft(touch).dy,
          greaterThanOrEqualTo(t.getTopLeft(nav).dy),
        );
        expect(t.getBottomLeft(text).dy, lessThanOrEqualTo(600 - 16));
        await t.tapAt(t.getBottomLeft(touch) + const Offset(2, -2));
      }
      expect(events, ['home', 'files', 'devices', 'me']);
      expect(t.takeException(), isNull);
    });
  }

  testWidgets('升级徽标只是装饰，直接点圆点也只打开一次更新入口', (t) async {
    final events = await mount(t, width: 360, scale: 1);
    final badge = find.byWidgetPredicate(
      (w) =>
          w is DecoratedBox &&
          w.decoration is BoxDecoration &&
          (w.decoration as BoxDecoration).shape == BoxShape.circle &&
          (w.decoration as BoxDecoration).color ==
              const QfPalette(QfThemeMode.light).toolbarBadge,
    );
    expect(t.getSize(badge), const Size.square(9));
    await t.tapAt(t.getCenter(badge));
    await t.pumpAndSettle();
    expect(events, ['update']);
    expect(t.takeException(), isNull);
  });

  testWidgets('四槽不足 192dp 时可横滑，末项和首项都能完整触达', (t) async {
    final events = await mount(t, width: 216, sides: 24);
    expect(t.takeException(), isNull);
    final bar = find.byType(QfTabBar);
    final last = find.ancestor(
      of: find.text('我的'),
      matching: find.byType(InkWell),
    );
    expect(t.getSize(last).width, greaterThanOrEqualTo(48));
    await t.tap(find.text('首页'));
    await t.drag(bar, const Offset(-100, 0));
    await t.pumpAndSettle();
    expect(t.getBottomRight(last).dx, lessThanOrEqualTo(216 - 24));
    await t.tap(find.text('我的'));
    expect(events, ['home', 'me']);
    expect(t.takeException(), isNull);
  });

  testWidgets('宽度恢复后回到单行顶栏，保留 56/64 基准和上下安全区', (t) async {
    await mount(t, width: 240, scale: 1, sides: 24);
    expect(t.takeException(), isNull);
    t.view.physicalSize = const Size(400, 600);
    await t.pumpAndSettle();
    expect(t.getSize(find.byType(QfAppHeader)).height, 56 + 24);
    expect(t.getSize(find.byType(QfTabBar)).height, 64 + 16);
    expect(t.takeException(), isNull);
  });
}
