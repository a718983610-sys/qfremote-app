import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/theme_session.dart';
import 'package:qfremote/core/license.dart';
import 'package:qfremote/services/settings.dart';
import 'package:qfremote/ui/core/widgets.dart';
import 'package:qfremote/ui/settings_page.dart';
import 'package:qfremote/ui/themed_app.dart';
import 'package:qfremote/ui/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const a = LicenseMe(username: 'sample-a', proActive: true, proUntilMs: 2000);
  const b = LicenseMe(username: 'sample-b');
  late int now;
  late QfSettings store;
  late ThemeSession model;
  final launches = <bool>[];
  Future<void> start({
    Map<String, Object> old = const {},
    Future<bool> Function(bool)? bridge,
  }) async {
    now = 1000;
    launches.clear();
    SharedPreferences.setMockInitialValues(old);
    store = await QfSettings.load();
    model = ThemeSession(
      settings: () => store,
      nowMs: () => now,
      applyIcon:
          bridge ??
          (v) async {
            launches.add(v);
            return true;
          },
    );
    addTearDown(model.dispose);
  }

  void load(LicenseMe? me, {bool dead = false}) =>
      model.receive(model.beginRead(), me, authDead: dead);
  bool select(String id) => model.select(id, epoch: model.epoch);

  test('旧版无归属目录不能泄露给新账号，未知主题不能写入', () async {
    await start(old: {'theme_id': 'pro-black-gold', 'theme': 'dark'});
    expect(model.modePref, isNull);
    expect(select('classic'), isFalse);
    load(b);
    expect(model.themeId, 'classic');
    expect(model.modePref, isNull);
    expect(select('pro-black-gold'), isFalse);
    expect(select('invalid'), isFalse);
    expect(store.appearanceFor('sample-b'), isNull);
  });

  test('兼容无旧目录时的设备手动偏好，新选择仅供本人', () async {
    await start(old: {'theme': 'blue'});
    load(b);
    expect(model.modePref, 'light');
    model.setMode('dark', epoch: model.epoch);
    expect(model.modePref, 'dark');
    load(a);
    expect(model.modePref, 'light');
    load(b);
    expect(model.modePref, 'dark');
    model.setMode('system', epoch: model.epoch);
    expect(model.modePref, isNull);
    expect(store.themePref, 'blue');
  });

  testWidgets('同账号到期回经典，续期恢复原选项，手动再选后不复活旧主题', (t) async {
    await start();
    load(a);
    await t.pump();
    expect(select('pro-gold-night'), isTrue);
    now = 1999;
    await t.pump(const Duration(milliseconds: 999));
    expect(model.isPro, isTrue);
    now = 2000;
    await t.pump(const Duration(milliseconds: 1));
    expect(model.isPro, isFalse);
    expect(model.themeId, 'classic');
    expect(model.modePref, 'light');
    expect(launches, [true, false]);
    expect(store.appearanceFor('sample-a'), 'pro-gold-night');
    load(
      const LicenseMe(username: 'sample-a', proActive: true, proUntilMs: 3100),
    );
    expect(model.themeId, 'pro-gold-night');
    expect(select('paper'), isTrue);
    now = 3200;
    model.refresh();
    expect(model.themeId, 'paper');
    load(const LicenseMe(username: 'sample-a', proActive: true));
    expect(model.themeId, 'paper');
    model.detach();
    await t.pump();
  });

  test('退出、A→B→A、旧代弹窗回写、进程重新加载', () async {
    await start();
    load(a);
    expect(select('pro-black-gold'), isTrue);
    final epoch = model.epoch;
    final issued = model.beginRead();
    model.detach();
    expect(model.isPro, isFalse);
    expect(model.themeId, 'classic');
    load(b);
    expect(select('graphite'), isTrue);
    expect(model.select('paper', epoch: epoch), isFalse);
    model.setMode('light', epoch: epoch);
    model.receive(issued, a);
    expect(model.themeId, 'graphite');
    load(a);
    expect(model.themeId, 'pro-black-gold');
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getKeys().any((k) => k.contains('sample')), isFalse);
    expect(prefs.getKeys().length, 2);
    final reboot = ThemeSession(
      settings: () => store,
      nowMs: () => now,
      applyIcon: (_) async => true,
    );
    addTearDown(reboot.dispose);
    expect(reboot.themeId, 'classic');
    expect(reboot.isPro, isFalse);
    reboot.receive(reboot.beginRead(), const LicenseMe(username: 'sample-a'));
    expect(reboot.themeId, 'classic');
    reboot.receive(reboot.beginRead(), a);
    expect(reboot.themeId, 'pro-black-gold');
  });

  test('撤权/401/强退/无核验身份均禁用；普通断网不把本人视为新身份', () async {
    await start();
    load(a);
    expect(select('custom'), isTrue);
    load(null);
    expect(model.themeId, 'custom');
    load(a, dead: true);
    expect(model.isPro, isFalse);
    expect(model.identified, isFalse);
    load(a);
    load(
      const LicenseMe(username: 'sample-a', proActive: true, forceLogout: true),
    );
    expect(model.isPro, isFalse);
    load(a);
    load(const LicenseMe(username: ' ', proActive: true));
    expect(model.isPro, isFalse);
    load(
      const LicenseMe(
        username: 'sample-a',
        proActive: true,
        decision: LicenseDecision(allow: false, code: 'G1', enforce: true),
      ),
    );
    expect(model.identified, isFalse);
    load(
      const LicenseMe(
        username: 'sample-a',
        proActive: true,
        decision: LicenseDecision(allow: false, code: 'G1', shadow: true),
      ),
    );
    expect(model.isPro, isTrue);
  });

  test('乱序响应不重开 Pro，同一刻提交也必须复核期限', () async {
    await start();
    final old = model.beginRead();
    load(b);
    model.receive(old, a);
    expect(model.isPro, isFalse);
    load(a);
    now = 2000;
    expect(select('pro-black-gold'), isFalse);
    expect(model.isPro, isFalse);
    now = 1200;
    model.refresh();
    expect(model.isPro, isFalse);
  });

  testWidgets('异步图标切换时退出，旧回执完成后必须补标准图标', (t) async {
    final first = Completer<bool>();
    await start(
      bridge: (v) {
        launches.add(v);
        return v ? first.future : Future.value(true);
      },
    );
    load(a);
    model.detach();
    load(b);
    expect(launches, [true]);
    first.complete(true);
    await t.pump();
    expect(launches, [true, false]);
    model.refresh();
    await t.pump();
    expect(launches, [true, false]);
  });

  testWidgets('图标平台拒绝后下次复核重试，不循环、不冒充成功', (t) async {
    await start(
      bridge: (v) async {
        launches.add(v);
        if (launches.length == 1) throw StateError('unavailable');
        return launches.length >= 3;
      },
    );
    load(b);
    await t.pump();
    expect(launches, [false]);
    for (int i = 0; i < 3; i++) {
      model.refresh();
      await t.pump();
    }
    expect(launches, [false, false, false]);
  });

  test('明确无期限与非法期限不混用', () {
    for (final sample in ['"oops"', 'false', '{}', '[]', '3.5']) {
      final me = LicenseMe.tryParse(
        '{"ok":true,"entitlement":{"proActive":true,"proUntil":$sample}}',
      )!;
      expect(me.proActiveAt(0), isFalse);
    }
    final permanent = LicenseMe.tryParse(
      '{"ok":true,"entitlement":{"proActive":true,"proUntil":null,"permanent":true}}',
    )!;
    expect(permanent.proActiveAt(5000000000000), isTrue);
  });

  test('专属色按目录而非深色模式决定；普通黑白和品牌版式不变', () {
    const ordinary = QfPalette(QfThemeMode.dark);
    const gold = QfPalette(QfThemeMode.dark, catalogId: 'pro-black-gold');
    const night = QfPalette(QfThemeMode.dark, catalogId: 'pro-gold-night');
    expect(ordinary.brand, Colors.white);
    expect(gold.brand, const Color(0xffc9a45c));
    expect(gold.cardColor, const Color(0xff151515));
    expect(night.pageColor, const Color(0xff111111));
    expect(night.brand, const Color(0xffe3c078));
    expect(gold.tileFill, ordinary.tileFill);
    expect(gold.tileBorder, ordinary.tileBorder);
    for (final p in [gold, night]) {
      expect(
        (p.brand.computeLuminance() + .05) /
            (p.cardColor.computeLuminance() + .05),
        greaterThan(4.5),
      );
    }
  });

  testWidgets('同亮度目录切换、到期和换账号：Material 与未传入 palette 的组件同步',
      (t) async {
    await start();
    final selection = ValueNotifier<QfThemeSelection>(
      (mode: QfThemeMode.light, catalogId: 'classic'),
    );
    addTearDown(selection.dispose);
    model.addListener(() {
      selection.value = (
        mode: resolveThemeMode(
          pref: model.modePref,
          platformBrightness: Brightness.light,
        ),
        catalogId: model.themeId,
      );
    });
    load(a);
    await t.pumpWidget(
      QfThemedApp(
        selection: selection,
        home: Scaffold(
          body: Column(
            children: [
              QfButton(label: '连接', onPressed: () {}),
              QfOutlinedButton(label: '同步', onPressed: () {}),
              const QfOfflineBanner(message: '当前离线'),
            ],
          ),
        ),
      ),
    );

    void check(QfPalette expected) {
      final ctx = t.element(find.byType(QfButton));
      final theme = Theme.of(ctx);
      expect(QfPalette.of(ctx).catalogId, expected.catalogId);
      final usesStandard = expected.catalogId == 'classic';
      expect(theme.scaffoldBackgroundColor,
          usesStandard ? expected.calmPage : expected.pageColor);
      expect(theme.dialogTheme.backgroundColor,
          usesStandard ? expected.calmSurface : expected.cardColor);
      expect(theme.filledButtonTheme.style!.backgroundColor!.resolve({}),
          expected.primaryActionFill);
      expect(theme.filledButtonTheme.style!.foregroundColor!.resolve({}),
          expected.primaryActionInk);
      expect(t.widget<FilledButton>(find.byType(FilledButton))
          .style!.backgroundColor!.resolve({}), expected.primaryActionFill);
      expect(t.widget<OutlinedButton>(find.byType(OutlinedButton))
          .style!.foregroundColor!.resolve({}), expected.secondaryActionInk);
      final banner = t.widget<Container>(find.descendant(
        of: find.byType(QfOfflineBanner),
        matching: find.byType(Container),
      ));
      expect(banner.color, expected.cardColor);
      if (expected.catalogId.startsWith('pro-')) {
        const states = {WidgetState.selected};
        expect(theme.colorScheme.primary, expected.brand);
        expect(theme.switchTheme.thumbColor!.resolve(states), expected.brand);
        expect(theme.switchTheme.trackColor!.resolve(states), expected.onBrand);
      }
    }

    const standard = QfPalette(QfThemeMode.light);
    const gold = QfPalette(QfThemeMode.dark, catalogId: 'pro-black-gold');
    const night = QfPalette(QfThemeMode.dark, catalogId: 'pro-gold-night');
    check(standard);
    expect(select(gold.catalogId), isTrue);
    await t.pump();
    check(gold);
    expect(select(night.catalogId), isTrue);
    await t.pump();
    check(night);
    now = 2000;
    await t.pump(const Duration(seconds: 1));
    check(standard);
    load(const LicenseMe(username: 'sample-a', proActive: true));
    await t.pump();
    check(night);
    load(b);
    await t.pump();
    check(standard);
    expect(select(gold.catalogId), isFalse);
    await t.pump();
    check(standard);
    await t.pumpWidget(const SizedBox.shrink());
  });

  Widget page() => MaterialApp(
    builder: (context, child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(1.6)),
      child: child!,
    ),
    home: ListenableBuilder(
      listenable: model,
      builder: (_, _) => SettingsPage(
        palette: QfPalette(
          model.modePref == 'dark' ? QfThemeMode.dark : QfThemeMode.light,
          catalogId: model.themeId,
        ),
        themeChoice: model.modePref == 'dark'
            ? ThemeChoice.dark
            : ThemeChoice.light,
        rememberDevice: false,
        rememberPassword: false,
        isPro: model.isPro,
        appearance: model,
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
  Future<void> press(WidgetTester t, Finder target) async {
    await t.ensureVisible(target);
    await t.pumpAndSettle();
    await t.tap(target);
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
  }

  testWidgets('320 宽大字：设置 → 主题 → 黑金；账号切换时旧弹层不可回写', (t) async {
    await start();
    load(a);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(320, 660);
    addTearDown(t.view.reset);
    await t.pumpWidget(page());
    await t.pumpAndSettle();
    await press(t, find.text('主题'));
    await press(t, find.text('Pro 黑金'));
    expect(model.themeId, 'pro-black-gold');
    expect(find.text('Pro 黑金'), findsOneWidget);
    await press(t, find.text('主题'));
    load(b);
    await t.pumpAndSettle();
    expect(find.text('账号已切换，请重新打开主题。'), findsOneWidget);
    expect(find.text('Pro 黑金'), findsNothing);
    await press(t, find.text('取消'));
    expect(model.themeId, 'classic');
  });

  testWidgets('弹窗已打开时到期，锁与可选项即时反映当前权益', (t) async {
    await start();
    load(a);
    await t.pumpWidget(page());
    await t.pumpAndSettle();
    await press(t, find.text('主题'));
    now = 2001;
    await t.pump(const Duration(seconds: 1));
    await t.pumpAndSettle();
    expect(find.byIcon(Icons.lock_outline), findsNWidgets(3));
    expect(
      t
          .widgetList<RadioListTile<String>>(find.byType(RadioListTile<String>))
          .where((e) => e.enabled == false)
          .length,
      3,
    );
    await press(t, find.text('纸白'));
    expect(model.themeId, 'paper');
  });
}
