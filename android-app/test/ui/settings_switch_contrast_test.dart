import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/settings_page.dart';
import 'package:qfremote/ui/theme.dart';

double _contrast(Color a, Color b) {
  final x = a.computeLuminance() + .05;
  final y = b.computeLuminance() + .05;
  return x > y ? x / y : y / x;
}

void main() {
  for (final (id, name, dark, _) in kThemeCatalog) {
    testWidgets('设置 · $name：三处开关的关态边界和两态滑块都能分辨', (t) async {
      final p = QfPalette(
        dark ? QfThemeMode.dark : QfThemeMode.light,
        catalogId: id,
      );
      await t.pumpWidget(
        MaterialApp(
          theme: dark ? QfTheme.dark() : QfTheme.light(),
          home: SettingsPage(
            palette: p,
            themeChoice: dark ? ThemeChoice.dark : ThemeChoice.light,
            rememberDevice: false,
            rememberPassword: true,
            keepScreenOn: false,
            onToggleKeepScreenOn: (_) {},
            currentVersion: '3.0.0',
            onThemeChoice: (_) {},
            onToggleRememberDevice: (_) {},
            onToggleRememberPassword: (_) {},
            onCheckUpdate: () {},
            onOpenTerms: () {},
            onLogout: () {},
          ),
        ),
      );
      await t.pumpAndSettle();
      final switches = t.widgetList<Switch>(find.byType(Switch));
      expect(switches.map((s) => s.value), [false, true, false]);
      for (final s in switches) {
        final theme = Theme.of(t.element(find.byWidget(s)));
        final scheme = theme.colorScheme;
        final style = theme.switchTheme;
        const off = <WidgetState>{};
        const on = {WidgetState.selected};
        final edge =
            s.trackOutlineColor?.resolve(off) ??
            style.trackOutlineColor?.resolve(off) ??
            scheme.outline;
        final inactive =
            s.inactiveTrackColor ??
            style.trackColor?.resolve(off) ??
            scheme.surfaceContainerHighest;
        final active =
            s.activeTrackColor ??
            style.trackColor?.resolve(on) ??
            scheme.primary;
        final left =
            s.thumbColor?.resolve(off) ??
            s.inactiveThumbColor ??
            style.thumbColor?.resolve(off) ??
            scheme.outline;
        final right =
            s.thumbColor?.resolve(on) ??
            s.activeThumbColor ??
            style.thumbColor?.resolve(on) ??
            scheme.onPrimary;
        expect(_contrast(edge, p.pageColor), greaterThanOrEqualTo(3));
        expect(_contrast(left, inactive), greaterThanOrEqualTo(3));
        expect(_contrast(right, active), greaterThanOrEqualTo(3));
        expect(_contrast(active, p.pageColor), greaterThanOrEqualTo(3));
      }
      expect(t.takeException(), isNull);
    });
  }
}
