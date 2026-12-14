import 'dart:ui' show SemanticsAction, Tristate;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/frame.dart';
import 'package:qfremote/ui/theme.dart';

Finder _statusNode(Finder tooltip) => find.ancestor(
  of: tooltip,
  matching: find.byWidgetPredicate(
    (w) => w is Semantics && w.properties.button == true,
  ),
).first;

void main() {
  for (final dark in [false, true]) {
    testWidgets('探活等待中不可重复触发，完成后热区与读屏操作恢复 dark=$dark', (
      tester,
    ) async {
      final busy = ValueNotifier(true);
      addTearDown(busy.dispose);
      final palette = QfPalette(dark ? QfThemeMode.dark : QfThemeMode.light);
      var probes = 0;
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(splashFactory: NoSplash.splashFactory),
          home: Scaffold(
            body: ValueListenableBuilder<bool>(
              valueListenable: busy,
              builder: (_, pending, _) => QfAppHeader(
                palette: palette,
                title: '我的设备',
                probeColor: pending ? QfPalette.probeBusy : QfPalette.probeOk,
                probeBusy: pending,
                hasUpdate: false,
                showAdmin: false,
                onProbeTap: () => probes++,
                onUpdateTap: () {},
                onMenuAction: (_) {},
              ),
            ),
          ),
        ),
      );
      final waiting = find.byTooltip('正在检测服务器连接');
      expect(tester.getSize(waiting).shortestSide, greaterThanOrEqualTo(48));
      await tester.tap(waiting);
      await tester.pump();
      expect(probes, 0);
      final pending = tester.getSemantics(_statusNode(waiting)).getSemanticsData();
      expect(pending.flagsCollection.isEnabled, Tristate.isFalse);
      expect(pending.hasAction(SemanticsAction.tap), isFalse);

      busy.value = false;
      await tester.pump();
      expect(waiting, findsNothing);
      final action = find.byTooltip('检测服务器连接');
      final ready = tester.getSemantics(_statusNode(action)).getSemanticsData();
      expect(ready.flagsCollection.isEnabled, Tristate.isTrue);
      expect(ready.hasAction(SemanticsAction.tap), isTrue);
      await tester.tap(action);
      await tester.pump();
      expect(probes, 1);
    });
  }
}
