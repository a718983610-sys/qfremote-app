import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/background/visible_session_feedback.dart';
import 'package:qfremote/services/settings.dart';
import 'package:qfremote/ui/me_page.dart';
import 'package:qfremote/ui/settings_page.dart';
import 'package:qfremote/ui/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

// Exercise the real legacy preference cache. Only its platform store is fake.
const _channel = MethodChannel('plugins.flutter.io/shared_preferences');
const _key = 'flutter.session_keep_screen_on';
const _label = '远程控制时屏幕常亮';
const _pending = '正在保存常亮设置…';
const _failure = '常亮设置未保存，请重试';

class _Store {
  _Store([this.saved]);
  Object? saved;
  final writes = <bool>[];
  Future<bool> Function() reply = () async => true;

  Future<Object> handle(MethodCall call) async {
    if (call.method == 'getAll') return <String, Object>{_key: ?saved};
    expect(call.method, 'setBool');
    expect(call.arguments['key'], _key);
    final value = call.arguments['value'] as bool;
    writes.add(value);
    final ok = await reply();
    if (ok) saved = value;
    return ok;
  }

  Future<QfSettings> load(WidgetTester t) async {
    SharedPreferences.resetStatic();
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(_channel, handle);
    return QfSettings.load();
  }
}

Finder get _switch => find.descendant(
  of: find
      .ancestor(of: find.text(_label), matching: find.byType(InkWell))
      .first,
  matching: find.byType(Switch),
);

Future<void> _open(WidgetTester t) async {
  await t.ensureVisible(find.text('设置'));
  await t.tap(find.text('设置'));
  await t.pumpAndSettle();
  await t.ensureVisible(_switch);
  await t.pumpAndSettle();
  expect(_switch.hitTestable(), findsOneWidget);
}

Future<void> _reopen(WidgetTester t) async {
  await t.tap(find.byTooltip('返回'));
  await t.pumpAndSettle();
  await _open(t);
}

Future<VisibleSessionFeedback> _mount(
  WidgetTester t,
  QfSettings settings,
  List<String> events, {
  bool dark = false,
  bool active = true,
}) async {
  final feedback = VisibleSessionFeedback(
    screen: (on) async => events.add('screen:$on'),
    permission: () async => true,
    startNotice: () async => events.add('notice:on'),
    stopNotice: () async => events.add('notice:off'),
  );
  if (active) await feedback.enter(settings.keepScreenOn);
  final palette = QfPalette(dark ? QfThemeMode.dark : QfThemeMode.light);
  t.view.physicalSize = const Size(300, 480);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  await t.pumpWidget(
    MaterialApp(
      theme: dark ? QfTheme.dark() : QfTheme.light(),
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(2)),
        child: child!,
      ),
      home: Builder(
        builder: (context) => MePage(
          inAppShell: true,
          palette: palette,
          currentVersion: '3.0.0',
          hasUpdate: false,
          updateVersion: null,
          rememberLine: '',
          fallbackUser: '本地测试',
          fetchPoints: () async => null,
          onCheckUpdate: () {},
          onAccountAction: () {},
          onLogout: () {},
          onOpenSettings: () => Navigator.of(context).push(
            MaterialPageRoute<void>(
              builder: (_) => SettingsPage(
                palette: palette,
                themeChoice: ThemeChoice.followSystem,
                rememberDevice: false,
                rememberPassword: false,
                screenPreference: settings.screenPreference,
                onToggleKeepScreenOn: feedback.setScreenPreference,
                currentVersion: '3.0.0',
                onThemeChoice: (_) {},
                onToggleRememberDevice: (_) {},
                onToggleRememberPassword: (_) {},
                onCheckUpdate: () {},
                onOpenTerms: () {},
                onLogout: () {},
              ),
            ),
          ),
        ),
      ),
    ),
  );
  await t.pumpAndSettle();
  await _open(t);
  return feedback;
}

void main() {
  for (final throws in [false, true]) {
    testWidgets('存储拒绝或异常不改变会话，可在原位重试；异常=$throws', (t) async {
      final store = _Store(false)
        ..reply = () async {
          if (throws) throw PlatformException(code: 'DISK_FAILURE');
          return false;
        };
      final s = await store.load(t);
      final events = <String>[];
      await _mount(t, s, events, dark: throws);
      await t.tap(_switch);
      await t.pumpAndSettle();
      expect(events, ['notice:on']);
      expect(t.widget<Switch>(_switch).value, isFalse);
      expect(s.keepScreenOn, isFalse);
      expect((await QfSettings.load()).keepScreenOn, isFalse);
      expect(find.text(_failure), findsOneWidget);
      expect(find.textContaining('DISK_FAILURE'), findsNothing);
      expect(find.text('改完马上生效'), findsNothing);
      final error = find.text(_failure);
      final announced = t.getSemantics(_switch).getSemanticsData();
      expect(announced.flagsCollection.isLiveRegion, isTrue);
      expect(announced.label, contains(_label));
      expect(announced.label, contains(_failure));
      expect(MediaQuery.textScalerOf(t.element(error)).scale(16), 32);
      expect(
        t.getRect(error).bottom,
        lessThanOrEqualTo(t.getRect(_switch).top),
      );
      await _reopen(t);
      expect(t.widget<Switch>(_switch).value, isFalse);
      store.reply = () async => true;
      await t.tap(_switch);
      await t.pumpAndSettle();
      expect(events, ['notice:on', 'screen:true']);
      expect(store.writes, [true, true]);
      expect(find.text(_failure), findsNothing);
      expect(t.widget<Switch>(_switch).value, isTrue);
      expect((await store.load(t)).keepScreenOn, isTrue);
      expect(t.takeException(), isNull);
    });
  }

  testWidgets('写入中关闭再进仍锁定，成功后仅应用一次，通知独立', (t) async {
    final result = Completer<bool>();
    final store = _Store()..reply = () => result.future;
    final s = await store.load(t);
    final events = <String>[];
    final feedback = await _mount(t, s, events);
    await t.tap(_switch);
    await t.tap(_switch);
    await t.pumpAndSettle();
    expect(store.writes, [false]);
    expect(s.keepScreenOn, isTrue);
    expect((await QfSettings.load()).keepScreenOn, isTrue);
    expect(t.widget<Switch>(_switch).onChanged, isNull);
    expect(t.widget<Switch>(_switch).value, isTrue);
    expect(find.text(_pending), findsOneWidget);
    await _reopen(t);
    expect(t.widget<Switch>(_switch).onChanged, isNull);
    expect(events, ['screen:true', 'notice:on']);
    result.complete(true);
    await t.pumpAndSettle();
    expect(events, ['screen:true', 'notice:on', 'screen:false']);
    expect(feedback.noticeActive, isTrue);
    expect(t.widget<Switch>(_switch).value, isFalse);
    expect(t.widget<Switch>(_switch).onChanged, isNotNull);
    expect(find.text(_pending), findsNothing);
    expect((await store.load(t)).keepScreenOn, isFalse);
    expect(t.takeException(), isNull);
  });

  testWidgets('非会话中只存偏好，不点亮或发通知；下一次会话才使用', (t) async {
    final store = _Store(false);
    final s = await store.load(t);
    final events = <String>[];
    final feedback = await _mount(t, s, events, active: false, dark: true);
    expect(t.getSize(_switch).height, greaterThanOrEqualTo(48));
    await t.tap(_switch);
    await t.pumpAndSettle();
    expect(events, isEmpty);
    final cold = await store.load(t);
    expect(cold.keepScreenOn, isTrue);
    await feedback.enter(cold.keepScreenOn);
    expect(events, ['screen:true', 'notice:on']);
    expect(t.takeException(), isNull);
  });

  testWidgets('后台确认后等回前台才亮屏，之后关闭会话不留常亮', (t) async {
    final result = Completer<bool>();
    final store = _Store(false)..reply = () => result.future;
    final s = await store.load(t);
    final events = <String>[];
    final feedback = await _mount(t, s, events);
    await t.tap(_switch);
    await t.pump();
    feedback.noteBackgrounded();
    result.complete(true);
    await t.pumpAndSettle();
    expect(events, ['notice:on']);
    expect(s.keepScreenOn, isTrue);
    await feedback.noteResumed();
    await feedback.end();
    expect(events, ['notice:on', 'screen:true', 'screen:false', 'notice:off']);
    expect(t.takeException(), isNull);
  });

  testWidgets('用户离开且会话已结束，迟到的保存成功不得亮屏或重启通知', (t) async {
    final result = Completer<bool>();
    final store = _Store(false)..reply = () => result.future;
    final s = await store.load(t);
    final events = <String>[];
    final feedback = await _mount(t, s, events);
    await t.tap(_switch);
    await t.pump();
    await t.tap(find.byTooltip('返回'));
    await t.pumpAndSettle();
    await feedback.end();
    result.complete(true);
    await t.pumpAndSettle();
    await feedback.noteResumed();
    expect(events, ['notice:on', 'notice:off']);
    expect(s.keepScreenOn, isTrue);
    expect(t.takeException(), isNull);
  });

  testWidgets('无效旧值按默认开启，失败预写不能污染二次读取', (t) async {
    final store = _Store('bad')..reply = () async => false;
    final s = await store.load(t);
    expect(s.keepScreenOn, isTrue);
    await s.setKeepScreenOn(false);
    expect((await QfSettings.load()).keepScreenOn, isTrue);
    expect(store.saved, 'bad');
  });
}
