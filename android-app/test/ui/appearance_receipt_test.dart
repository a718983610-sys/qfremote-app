import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/theme_session.dart';
import 'package:qfremote/core/license.dart';
import 'package:qfremote/services/settings.dart';
import 'package:qfremote/ui/core/text_action.dart';
import 'package:qfremote/ui/settings_page.dart';
import 'package:qfremote/ui/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _channel = MethodChannel('plugins.flutter.io/shared_preferences');
const _a = LicenseMe(username: 'fixture-A');
const _b = LicenseMe(username: 'fixture-B');
const _saving = '正在保存外观…';
const _failed = '外观未保存到本机，仅本次生效。';
const _retry = '重试保存';

class _Platform {
  final disk = <String, String>{};
  final writes = <String>[];
  Future<bool> Function() reply = () async => true;

  Future<QfSettings> open(WidgetTester t) async {
    SharedPreferences.resetStatic();
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(_channel, (
      call,
    ) async {
      if (call.method == 'getAll') return disk;
      expect(call.method, 'setString');
      final key = call.arguments['key'] as String;
      expect(key, matches(RegExp(r'^flutter\.appearance_v2\.[0-9a-f]{64}$')));
      final value = call.arguments['value'] as String;
      writes.add(value);
      final ok = await reply();
      if (ok) disk[key] = value;
      return ok;
    });
    return QfSettings.load();
  }
}

Future<ThemeSession> _mount(WidgetTester t, QfSettings store) async {
  final model = ThemeSession(
    settings: () => store,
    nowMs: () => 0,
    applyIcon: (_) async => true,
  );
  addTearDown(model.dispose);
  model.receive(model.beginRead(), _a);
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(320, 720);
  addTearDown(t.view.reset);
  await t.pumpWidget(
    MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(textScaler: TextScaler.linear(1.6)),
        child: child!,
      ),
      home: ListenableBuilder(
        listenable: model,
        builder: (context, _) => SettingsPage(
          palette: QfPalette(
            model.modePref == 'dark' ? QfThemeMode.dark : QfThemeMode.light,
            catalogId: model.themeId,
          ),
          themeChoice: switch (model.modePref) {
            'dark' => ThemeChoice.dark,
            'light' => ThemeChoice.light,
            _ => ThemeChoice.followSystem,
          },
          appearance: model,
          rememberDevice: false,
          rememberPassword: false,
          currentVersion: '3.0.0',
          onThemeChoice: (v) => model.setMode(
            v == ThemeChoice.followSystem ? 'system' : v.name,
            epoch: model.epoch,
          ),
          onToggleRememberDevice: (_) {},
          onToggleRememberPassword: (_) {},
          onCheckUpdate: () {},
          onOpenTerms: () {},
          onLogout: () {},
        ),
      ),
    ),
  );
  await t.pumpAndSettle();
  return model;
}

Future<void> _tap(WidgetTester t, String label) async {
  final item = find.text(label);
  await t.ensureVisible(item);
  await t.pumpAndSettle();
  await t.tap(item);
  await t.pumpAndSettle();
  expect(t.takeException(), isNull);
}

void main() {
  for (final mode in [false, true]) {
    testWidgets('设置：${mode ? "深色模式写入异常" : "主题写入拒绝"}保留本次显示、明确失败、原位重试', (
      t,
    ) async {
      final platform = _Platform();
      final store = await platform.open(t);
      final session = await _mount(t, store);
      await _tap(t, '主题');
      await _tap(t, '纸白');
      expect(store.appearanceFor('fixture-A'), 'paper');
      platform.reply = () async {
        if (mode) throw PlatformException(code: 'PRIVATE_DISK_ERROR');
        return false;
      };
      await _tap(t, mode ? '深色模式' : '主题');
      await _tap(t, mode ? '深色' : '石墨灰');
      expect(session.themeId, mode ? 'mono-dark' : 'graphite');
      expect(find.text(_failed), findsOneWidget);
      expect(find.textContaining('PRIVATE_DISK_ERROR'), findsNothing);
      expect((await QfSettings.load()).appearanceFor('fixture-A'), 'paper');
      expect(
        t
            .getSemantics(find.text(_failed))
            .getSemanticsData()
            .flagsCollection
            .isLiveRegion,
        isTrue,
      );
      final target = find.widgetWithText(QfTextAction, _retry);
      final face = find.widgetWithText(TextButton, _retry);
      expect(t.getSize(target).height, greaterThanOrEqualTo(QfScale.minTouch));
      expect(t.getSize(target).width, greaterThanOrEqualTo(QfScale.minTouch));
      expect(
        t.getSize(face).height,
        greaterThanOrEqualTo(QfScale.buttonVisualHeight),
      );
      platform.reply = () async => true;
      await _tap(t, _retry);
      expect(find.text(_failed), findsNothing);
      final applied = mode ? 'dark' : 'graphite';
      expect(platform.writes, ['paper', applied, applied]);
      expect((await platform.open(t)).appearanceFor('fixture-A'), applied);
    });
  }

  testWidgets('同账号串行确认，较早选择的回执不覆盖最后一次选择', (t) async {
    final first = Completer<bool>();
    final platform = _Platform()..reply = () => first.future;
    final store = await platform.open(t);
    final session = await _mount(t, store);
    await _tap(t, '主题');
    await _tap(t, '纸白');
    expect(find.text(_saving), findsOneWidget);
    platform.reply = () async => false;
    await _tap(t, '主题');
    await _tap(t, '石墨灰');
    expect(platform.writes, ['paper']);
    expect(session.themeId, 'graphite');
    first.complete(true);
    await t.pumpAndSettle();
    expect(platform.writes, ['paper', 'graphite']);
    expect(find.text(_saving), findsNothing);
    expect(find.text(_failed), findsOneWidget);
    expect(store.appearanceFor('fixture-A'), 'paper');
    session.receive(session.beginRead(), _b);
    await t.pumpAndSettle();
    expect(find.text(_failed), findsNothing);
    session.receive(session.beginRead(), _a);
    await t.pumpAndSettle();
    expect(session.themeId, 'paper');
  });

  testWidgets('换号后旧回执不污染新账号，重新登录不读失败预写值', (t) async {
    final first = Completer<bool>();
    final platform = _Platform()..reply = () => first.future;
    final store = await platform.open(t);
    final session = await _mount(t, store);
    await _tap(t, '主题');
    await _tap(t, '石墨灰');
    session.receive(session.beginRead(), _b);
    await t.pumpAndSettle();
    platform.reply = () async => true;
    await _tap(t, '主题');
    await _tap(t, '纸白');
    expect(store.appearanceFor('fixture-B'), 'paper');
    first.complete(false);
    await t.pumpAndSettle();
    expect(find.text(_failed), findsNothing);
    expect(session.themeId, 'paper');
    session.receive(session.beginRead(), _a);
    await t.pumpAndSettle();
    expect(session.themeId, 'classic');
    expect(store.appearanceFor('fixture-A'), isNull);
  });

  testWidgets('回到同一账号后重新跟踪待写；权益撤回后不可重试保存专属主题', (t) async {
    final first = Completer<bool>();
    final platform = _Platform()..reply = () => first.future;
    final store = await platform.open(t);
    final session = await _mount(t, store);
    const pro = LicenseMe(username: 'fixture-A', proActive: true);
    session.receive(session.beginRead(), pro);
    await t.pumpAndSettle();
    await _tap(t, '主题');
    await _tap(t, 'Pro 黑金');
    session.receive(session.beginRead(), _b);
    await t.pumpAndSettle();
    expect(find.text(_saving), findsNothing);
    session.receive(session.beginRead(), pro);
    await t.pumpAndSettle();
    expect(find.text(_saving), findsOneWidget);
    first.complete(false);
    await t.pumpAndSettle();
    expect(find.text(_retry), findsOneWidget);
    final staleRetry = t
        .widget<QfTextAction>(find.widgetWithText(QfTextAction, _retry))
        .onPressed!;
    session.receive(session.beginRead(), _a);
    staleRetry();
    await t.pumpAndSettle();
    expect(session.themeId, 'classic');
    expect(find.text(_retry), findsNothing);
    expect(platform.writes, ['pro-black-gold']);
    expect(store.appearanceFor('fixture-A'), isNull);
  });

  testWidgets('无已确认账号时只预览深色模式，不落盘也不带到下一账号', (t) async {
    final platform = _Platform();
    final session = await _mount(t, await platform.open(t));
    session.detach();
    await t.pumpAndSettle();
    await _tap(t, '深色模式');
    await _tap(t, '深色');
    expect(session.modePref, 'dark');
    expect(find.text('外观仅本次生效，未保存到本机。'), findsOneWidget);
    expect(find.text(_retry), findsNothing);
    expect(platform.writes, isEmpty);
    session.receive(session.beginRead(), _b);
    await t.pumpAndSettle();
    expect(session.modePref, isNull);
    expect(find.text('外观仅本次生效，未保存到本机。'), findsNothing);
  });
}
