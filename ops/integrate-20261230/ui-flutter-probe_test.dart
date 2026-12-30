import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qf_ui_probe/theme.dart';

void main() {
  test('default follows system brightness', () {
    expect(resolveThemeMode(platformBrightness: Brightness.light), QfThemeMode.blue);
    expect(resolveThemeMode(platformBrightness: Brightness.dark), QfThemeMode.dark);
  });

  test('stored preferences remain compatible and override brightness', () {
    expect(resolveThemeMode(pref: 'blue', platformBrightness: Brightness.dark), QfThemeMode.blue);
    expect(resolveThemeMode(pref: 'dark', platformBrightness: Brightness.light), QfThemeMode.dark);
    expect(QfThemeMode.blue.prefValue, 'blue');
    expect(QfThemeMode.dark.prefValue, 'dark');
  });

  test('neutral light and dark text and background tokens', () {
    const light = QfPalette(QfThemeMode.blue);
    const dark = QfPalette(QfThemeMode.dark);
    expect(light.pageColor, const Color(0xFFF7F7F7));
    expect(dark.pageColor, const Color(0xFF181818));
    expect(light.onCard, const Color(0xFF2C2C2C));
    expect(dark.onCard, const Color(0xFFEFEFEF));
    expect(QfPalette.brand, const Color(0xFF686868));
  });

  test('semantic status tokens remain distinct', () {
    expect(QfPalette.probeOk, const Color(0xFF1DB954));
    expect(QfPalette.probeBad, const Color(0xFFE5484D));
    expect(QfPalette.probeBusy, const Color(0xFFF5A623));
  });

  testWidgets('light list row uses neutral primary icon', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      home: Scaffold(body: QfListRow(
        palette: QfPalette(QfThemeMode.blue),
        icon: Icons.info,
        title: 'Settings',
        subtitle: 'Appearance',
      )),
    ));
    expect(find.text('Settings'), findsOneWidget);
    expect(find.text('Appearance'), findsOneWidget);
    expect(tester.widget<Icon>(find.byIcon(Icons.info)).color, const Color(0xFF686868));
    expect(tester.takeException(), isNull);
  });

  testWidgets('dark list row uses lighter contrasting icon', (tester) async {
    await tester.pumpWidget(const MaterialApp(
      home: Scaffold(body: QfListRow(
        palette: QfPalette(QfThemeMode.dark),
        icon: Icons.info,
        title: 'Settings',
      )),
    ));
    expect(find.text('Settings'), findsOneWidget);
    expect(tester.widget<Icon>(find.byIcon(Icons.info)).color, const Color(0xFFA0A0A0));
    expect(tester.takeException(), isNull);
  });
}
