import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:qfremote/ui/settings_page.dart';
import 'package:qfremote/ui/theme.dart';

void main() {
  testWidgets('settings follow external changes and wrap on narrow large-text layout', (tester) async {
    SharedPreferences.setMockInitialValues({});
    await tester.binding.setSurfaceSize(const Size(320, 800));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    Widget page(ThemeChoice choice, bool keepOn) => MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(1.4)),
        child: child!,
      ),
      home: SettingsPage(
        palette: const QfPalette(QfThemeMode.light),
        themeChoice: choice,
        rememberDevice: false,
        rememberPassword: false,
        keepScreenOn: keepOn,
        currentVersion: '3.0.0',
        onThemeChoice: (_) {},
        onToggleRememberDevice: (_) {},
        onToggleRememberPassword: (_) {},
        onToggleKeepScreenOn: (_) {},
        onCheckUpdate: () {},
        onOpenTerms: () {},
        onLogout: () {},
      ),
    );
    await tester.pumpWidget(page(ThemeChoice.followSystem, true));
    await tester.pumpAndSettle();
    expect(find.text('跟随系统深浅'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(page(ThemeChoice.dark, false));
    await tester.pumpAndSettle();
    expect(find.text('黑底白字'), findsOneWidget);
    expect(find.text('跟随系统深浅'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
