import 'dart:ui' show SemanticsAction;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/settings_page.dart';
import 'package:qfremote/ui/theme.dart';

void main() {
  for (final large in [false, true]) {
    testWidgets('设置 → 主题 → 取消：读屏和边带可点击，不回写主题；大字=$large', (t) async {
      t.view.physicalSize = const Size(320, 640);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      var changes = 0;
      await t.pumpWidget(
        MaterialApp(
          theme: large ? QfTheme.dark() : QfTheme.light(),
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(
              context,
            ).copyWith(textScaler: TextScaler.linear(large ? 2 : 1)),
            child: child!,
          ),
          home: SettingsPage(
            palette: QfPalette(large ? QfThemeMode.dark : QfThemeMode.light),
            themeChoice: large ? ThemeChoice.dark : ThemeChoice.light,
            rememberDevice: false,
            rememberPassword: false,
            currentVersion: '3.0.0',
            onThemeChoice: (_) => changes++,
            onToggleRememberDevice: (_) {},
            onToggleRememberPassword: (_) {},
            onCheckUpdate: () {},
            onOpenTerms: () {},
            onLogout: () {},
          ),
        ),
      );
      await t.pumpAndSettle();
      final picker = find.text('主题');
      await t.ensureVisible(picker);
      await t.pumpAndSettle();
      await t.tap(picker);
      await t.pumpAndSettle();
      final cancel = find.text('取消');
      expect(cancel.hitTestable(), findsOneWidget);
      final action = find.widgetWithText(TextButton, '取消');
      final face = t.getRect(action);
      final data = t.getSemantics(cancel).getSemanticsData();
      debugPrint(
        'settings: scale=${large ? 2 : 1}, visual=${face.size} semantics=${data.rect.size}',
      );
      expect(data.flagsCollection.isButton, isTrue);
      expect(data.hasAction(SemanticsAction.tap), isTrue);
      expect(data.rect.height, greaterThanOrEqualTo(44));
      expect(data.rect.width, greaterThanOrEqualTo(44));
      expect(
        MediaQuery.textScalerOf(t.element(cancel)).scale(14),
        large ? 28 : 14,
      );
      if (!large) expect(face.height, 40);
      await t.tapAt(face.topCenter - const Offset(0, 1));
      await t.pumpAndSettle();
      expect(find.byType(AlertDialog), findsNothing);
      expect(find.text('主题'), findsOneWidget);
      expect(changes, 0);
      expect(t.takeException(), isNull);
    });
  }
}
