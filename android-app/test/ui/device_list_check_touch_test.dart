import 'dart:ui' show SemanticsAction;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/features/devices/device_list_check_action.dart';
import 'package:qfremote/ui/theme.dart';

void main() {
  for (final large in [false, true]) {
    testWidgets('设备列表就绪前：文字按钮的两侧边带、中心各只回调一次；大字=$large', (t) async {
      var taps = 0;
      t.view.physicalSize = large ? const Size(220, 120) : const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      await t.pumpWidget(
        MaterialApp(
          theme: large ? QfTheme.dark() : QfTheme.light(),
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(
              context,
            ).copyWith(textScaler: TextScaler.linear(large ? 2 : 1)),
            child: child!,
          ),
          home: Scaffold(body: DeviceListCheckAction(onPressed: () => taps++)),
        ),
      );
      const label = '核实当前账号的设备列表';
      final action = find.widgetWithText(TextButton, label);
      await t.ensureVisible(action);
      await t.pump();
      final box = t.getRect(action);
      final data = t.getSemantics(find.text(label)).getSemanticsData();
      debugPrint(
        'device fallback: scale=${large ? 2 : 1}, visual=${box.size} semantics=${data.rect.size}',
      );
      expect(data.flagsCollection.isButton, isTrue);
      expect(data.label, label);
      expect(data.hasAction(SemanticsAction.tap), isTrue);
      expect(data.rect.height, greaterThanOrEqualTo(44));
      expect(data.rect.width, greaterThanOrEqualTo(44));
      expect(data.rect.height, box.height + 4);
      expect(
        MediaQuery.textScalerOf(t.element(action)).scale(14),
        large ? 28 : 14,
      );
      if (large) {
        expect(box.height, greaterThan(40));
      } else {
        expect(box.height, 40);
      }
      for (final y in [box.top - 1, box.center.dy, box.bottom + 1]) {
        final before = taps;
        await t.tapAt(Offset(box.center.dx, y));
        expect(taps, before + 1);
      }
      expect(t.takeException(), isNull);
    });
  }
}
