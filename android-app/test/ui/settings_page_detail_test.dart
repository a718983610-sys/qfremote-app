import 'dart:io';
import 'dart:ui' as ui;
import 'package:flutter/services.dart';
import 'package:flutter/rendering.dart';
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
    final capture = Platform.environment['QFR_SETTINGS_CAPTURE'];
    final fontPath = Platform.environment['QFR_SETTINGS_FONT'];
    final iconPath = Platform.environment['QFR_SETTINGS_ICONS'];
    final boundary = GlobalKey();
    if (capture != null && fontPath != null) {
      final bytes = File(fontPath).readAsBytesSync();
      await tester.runAsync(() async {
        await (FontLoader('QFReviewCJK')
              ..addFont(Future.value(ByteData.sublistView(bytes))))
            .load();
        if (iconPath != null) {
          final icons = File(iconPath).readAsBytesSync();
          await (FontLoader('MaterialIcons')
                ..addFont(Future.value(ByteData.sublistView(icons))))
              .load();
        }
      });
    }
    Widget page(ThemeChoice choice, bool keepOn) => RepaintBoundary(key: boundary, child: MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: capture == null ? null : ThemeData(fontFamily: 'QFReviewCJK'),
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
    ));
    await tester.pumpWidget(page(ThemeChoice.followSystem, true));
    await tester.pumpAndSettle();
    expect(find.text('跟随系统深浅'), findsOneWidget);
    expect(find.text('远程连接与权限'), findsOneWidget);
    if (capture != null) {
      await tester.runAsync(() async {
        final render = boundary.currentContext!.findRenderObject()!
            as RenderRepaintBoundary;
        final image = await render.toImage(pixelRatio: 2);
        final bytes = (await image.toByteData(format: ui.ImageByteFormat.png))!;
        File(capture).writeAsBytesSync(bytes.buffer.asUint8List());
        image.dispose();
      });
    }
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(page(ThemeChoice.dark, false));
    await tester.pumpAndSettle();
    expect(find.text('黑底白字'), findsOneWidget);
    expect(find.text('跟随系统深浅'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
