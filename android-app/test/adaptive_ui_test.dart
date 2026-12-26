// 【冻结注明 v6 冻结⑮】本文件在纯冻结树下跳过：
// 它 import lib/core/manifest.dart，而 manifest.dart:4 import 未冻结的
// 第二批文件 lib/core/release_signature.dart，纯冻结树下整个文件加载失败。
// 第二批合入后恢复本文件。
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/manifest.dart';
import 'package:qfremote/core/slot_nav.dart';
import 'package:qfremote/services/lock_client.dart';
import 'package:qfremote/services/points.dart';
import 'package:qfremote/services/probe.dart';
import 'package:qfremote/ui/about.dart';
import 'package:qfremote/ui/force_update.dart';
import 'package:qfremote/ui/frame.dart';
import 'package:qfremote/ui/core/widgets.dart';
import 'package:qfremote/ui/lock.dart';
import 'package:qfremote/ui/logout_confirm.dart';
import 'package:qfremote/ui/me_page.dart';
import 'package:qfremote/ui/settings_page.dart';
import 'package:qfremote/ui/overlays.dart';
import 'package:qfremote/ui/theme.dart';

/// 适配增强点验（2.3.0 追加三）：多视口无溢出、刘海/手势条安全区、
/// 键盘弹起可达、旋转不丢状态、深色可构建、主题跟随系统裁决。
/// 说明：登录/设备/好友/聊天/论坛/「我的」是 WebView 内的网页（壳只提供
/// 工具栏＋安全区＋WebView 区域），本套件验壳的全部原生面。

const _sizes = <String, Size>{
  '小屏 360x640': Size(360, 640),
  '主流20:9 360x800': Size(360, 800),
  '长屏21:9 360x840': Size(360, 840),
  '平板 800x1280': Size(800, 1280),
  '横屏小 640x360': Size(640, 360),
  '横屏平板 1280x800': Size(1280, 800),
};

void _setView(WidgetTester tester, Size size) {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
    tester.view.resetPadding();
    tester.view.resetViewInsets();
  });
}

ReleaseEntry _entry({String notes = '更新说明'}) => ReleaseEntry(
      version: '2.3.0',
      notes: notes,
      url: 'https://example.com/qfremote.apk',
      sha256: 'a' * 64,
      size: 1000,
    );

AboutDeps _aboutDeps(QfPalette p) => AboutDeps(
      currentVersion: '2.2.0',
      palette: p,
      probeNow: () async => ProbeResult(
          ok: true, at: DateTime(2026, 10, 25), elapsedMs: 5, statusCode: 200),
      checkUpdate: () async => null,
      download: (e, cb) async => File(''),
      openInstaller: (f) async {},
      diagnosticsText: () async => '诊断信息',
      fetchPoints: () async => null,
    );

void main() {
  testWidgets('about detail pairs fit narrow large text', (tester) async {
    _setView(tester, const Size(320, 640));
    final p = QfPalette(QfThemeMode.dark);
    await tester.pumpWidget(MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(2)),
        child: child!,
      ),
      home: Scaffold(body: Builder(builder: (ctx) => Center(child: TextButton(
        onPressed: () => showQfAboutDialog(ctx, _aboutDeps(p)),
        child: const Text('打开关于大字号'),
      )))),
    ));
    await tester.tap(find.text('打开关于大字号'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(MediaQuery.textScalerOf(tester.element(find.byType(Dialog))).scale(13), 26);
    expect(find.text('当前版本'), findsOneWidget);
    await tester.ensureVisible(find.text('服务器'));
    expect(tester.takeException(), isNull);
    await tester.ensureVisible(find.byTooltip('关闭'));
    await tester.tap(find.byTooltip('关闭'));
    await tester.pumpAndSettle();
    expect(find.byType(Dialog), findsNothing);
  });

  testWidgets('logout dialog stays reachable on short landscape at 2x text', (tester) async {
    _setView(tester, const Size(640, 260));
    var loggedOut = false;
    await tester.pumpWidget(MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(2)),
        child: child!,
      ),
      home: Scaffold(body: Builder(builder: (ctx) => Center(child: TextButton(
        onPressed: () => confirmAndLogout(ctx, palette: QfPalette(QfThemeMode.light),
            onLogout: () => loggedOut = true),
        child: const Text('打开退出确认'),
      )))),
    ));
    await tester.tap(find.text('打开退出确认'));
    await tester.pumpAndSettle();
    expect(MediaQuery.textScalerOf(tester.element(find.byType(AlertDialog))).scale(13), 26);
    expect(tester.widget<AlertDialog>(find.byType(AlertDialog)).scrollable, isTrue);
    expect(tester.takeException(), isNull);
    await tester.ensureVisible(find.text('取消'));
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(loggedOut, isFalse);
    expect(find.byType(AlertDialog), findsNothing);
  });

  testWidgets('short landscape splash retains reachable recovery cancel', (tester) async {
    _setView(tester, const Size(640, 220));
    var cancelled = false;
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: SplashView(
      palette: QfPalette(QfThemeMode.light), version: '3.0.0',
      note: '正在恢复登录，请稍候。' * 4,
      onCancelRecovery: () => cancelled = true,
    ))));
    await tester.pump();
    expect(tester.takeException(), isNull);
    final cancel = find.text('取消恢复，直接登录');
    await tester.ensureVisible(cancel);
    await tester.tap(cancel);
    await tester.pump();
    expect(cancelled, isTrue);
    expect(tester.takeException(), isNull);
  });

  testWidgets('R01/R02 page header grows at 2x text and right action cannot squeeze title', (tester) async {
    _setView(tester, const Size(320, 640));
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Builder(
      builder: (context) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(2)),
        child: Column(children: [
          QfPageHeader(
            palette: QfPalette(QfThemeMode.light),
            title: '隐私锁与设备管理设置',
            rightText: '保存并同步全部设置',
            onRightTap: () {},
            onBack: () {},
          ),
          QfAppHeader(
            palette: QfPalette(QfThemeMode.light),
            title: '我的设备与连接状态',
            probeColor: QfPalette.probeOk,
            probeBusy: false,
            hasUpdate: true,
            showAdmin: true,
            onProbeTap: () {},
            onUpdateTap: () {},
            onMenuAction: (_) {},
          ),
        ]),
      ),
    ))));
    await tester.pump();
    expect(tester.takeException(), isNull);
    // R01: headers grow past the fixed 56dp baseline instead of clipping.
    expect(tester.getSize(find.byType(QfPageHeader)).height, greaterThan(56));
    expect(tester.getSize(find.byType(QfAppHeader)).height, greaterThan(56));
    // R02: at 320dp/2x the title keeps at least the right action's width.
    final titleWidth = tester.getSize(find.text('隐私锁与设备管理设置')).width;
    final rightWidth = tester.getSize(find.text('保存并同步全部设置')).width;
    expect(titleWidth, greaterThanOrEqualTo(rightWidth));
  });

  testWidgets('status pill wraps in a constrained large-text layout', (tester) async {
    _setView(tester, const Size(320, 640));
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Builder(
      builder: (context) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(2)),
        child: const Center(child: SizedBox(width: 112, child: QfStatusPill(
          status: QfStatus.warning, label: '等待同步的状态说明',
        ))),
      ),
    ))));
    expect(tester.takeException(), isNull);
    expect(tester.getSize(find.byType(QfStatusPill)).width, lessThanOrEqualTo(112));
  });

  group('多视口×双主题：关键原生面无溢出、无异常', () {
    for (final entry in _sizes.entries) {
      for (final mode in QfThemeMode.values) {
        testWidgets('${entry.key} / ${mode.name}', (tester) async {
          _setView(tester, entry.value);
          final p = QfPalette(mode);

          // 开屏页
          await tester.pumpWidget(MaterialApp(
              home: Scaffold(
                  body: SplashView(palette: p, version: '2.2.0'))));
          await tester.pump();
          expect(tester.takeException(), isNull);
          expect(find.text('QFRemote'), findsOneWidget);

          // 断线页：重试按钮必须在可视范围内
          await tester.pumpWidget(MaterialApp(
              home: Scaffold(
                  body: OfflineView(
                      palette: p, secondsLeft: 5, onRetryNow: () {}))));
          await tester.pump();
          expect(tester.takeException(), isNull);
          final retry = tester.getRect(find.text('立即重试'));
          expect(retry.bottom, lessThanOrEqualTo(entry.value.height + 0.5));
          expect(retry.top, greaterThanOrEqualTo(-0.5));

          // 强更页（长更新说明也不许溢出）
          await tester.pumpWidget(MaterialApp(
              home: Scaffold(
                  body: ForceUpdateView(
                palette: p,
                currentVersion: '2.2.0',
                entry: _entry(notes: '本次更新说明。' * 60),
                download: (e, cb) async => File(''),
                openInstaller: (f) async {},
              ))));
          await tester.pump();
          expect(tester.takeException(), isNull);
          expect(find.text('立即更新'), findsOneWidget);

          // 隐私锁页（Mock 数据）
          LockClient.resetMock();
          await tester.pumpWidget(MaterialApp(
              home: LockPage(
                  palette: p,
                  onNeedLogin: () {},
                  client: LockClient(mock: true))));
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 300));
          expect(tester.takeException(), isNull);
          expect(find.byType(ListView), findsOneWidget);
        });
      }
    }
  });

  testWidgets('关于面板：小屏＋深色下可打开、无溢出、关键行齐全', (tester) async {
    _setView(tester, const Size(360, 640));
    final p = QfPalette(QfThemeMode.dark);
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: Builder(
          builder: (ctx) => Center(
            child: FilledButton(
              onPressed: () => showQfAboutDialog(ctx, _aboutDeps(p)),
              child: const Text('打开关于'),
            ),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('打开关于'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.text('当前版本'), findsOneWidget);
    expect(find.text('使用时长'), findsOneWidget);
    expect(find.text('我的积分'), findsOneWidget);
    expect(find.text('检查更新'), findsOneWidget);
  });

  testWidgets('刘海/手势条：强更页按钮不进顶部挖孔区、不被底部手势条压', (tester) async {
    _setView(tester, const Size(390, 844));
    tester.view.padding = const FakeViewPadding(top: 47, bottom: 34);
    final p = QfPalette(QfThemeMode.light);
    await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: ForceUpdateView(
      palette: p,
      currentVersion: '2.2.0',
      entry: _entry(),
      download: (e, cb) async => File(''),
      openInstaller: (f) async {},
    ))));
    await tester.pump();
    expect(tester.takeException(), isNull);
    final btn = tester.getRect(find.text('立即更新'));
    expect(btn.bottom, lessThanOrEqualTo(844 - 34 + 0.5));
    final title = tester.getRect(find.text('需要更新'));
    expect(title.top, greaterThanOrEqualTo(47 - 0.5));
    // 三个全屏原生面都自带 SafeArea（主页面另有外层 SafeArea，见 main.dart）
    expect(find.byType(SafeArea), findsWidgets);
  });

  testWidgets('锁页底部安全区：body 带 SafeArea(top:false)', (tester) async {
    _setView(tester, const Size(390, 844));
    tester.view.padding = const FakeViewPadding(bottom: 34);
    LockClient.resetMock();
    await tester.pumpWidget(MaterialApp(
        home: LockPage(
            palette: QfPalette(QfThemeMode.light),
            onNeedLogin: () {},
            client: LockClient(mock: true))));
    await tester.pump();
    final safe = tester.widgetList<SafeArea>(find.byType(SafeArea)).toList();
    expect(safe.any((s) => s.top == false && s.bottom == true), isTrue);
    expect(tester.takeException(), isNull);
  });

  testWidgets('键盘弹起：锁页内嵌表单输入框可滚动到可见、无溢出', (tester) async {
    _setView(tester, const Size(360, 640));
    LockClient.resetMock();
    await tester.pumpWidget(MaterialApp(
        home: LockPage(
            palette: QfPalette(QfThemeMode.light),
            onNeedLogin: () {},
            client: LockClient(mock: true))));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    // 打开一台未锁定机主设备的开关 → 卡内展开「设置本次密码」表单（样图 m07）
    // （种子里有一台已锁定：点它会先弹关闭确认，取消后继续找下一台）
    final switches = find.byType(Switch);
    expect(switches, findsWidgets);
    final count = switches.evaluate().length;
    var opened = false;
    for (var i = 0; i < count && !opened; i++) {
      await tester.tap(find.byType(Switch).at(i));
      await tester.pumpAndSettle();
      if (find.text('设置本次密码（至少 4 位）').evaluate().isNotEmpty) {
        opened = true;
      } else if (find.text('取消').evaluate().isNotEmpty) {
        await tester.tap(find.text('取消').last);
        await tester.pumpAndSettle();
      }
    }
    expect(opened, isTrue, reason: '应能展开卡内启用表单');
    expect(find.byType(TextField), findsNWidgets(2));
    // 键盘弹起占下半屏：表单在列表内可滚动，字段滚到可见区后不被键盘压
    tester.view.viewInsets = const FakeViewPadding(bottom: 300);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await tester.ensureVisible(find.byType(TextField).first);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    final field = tester.getRect(find.byType(TextField).first);
    expect(field.bottom, lessThanOrEqualTo(640 - 300 + 1));
    await tester.ensureVisible(find.text('打开隐私锁'));
    await tester.pumpAndSettle();
    final okBtn = tester.getRect(find.text('打开隐私锁'));
    expect(okBtn.bottom, lessThanOrEqualTo(640 - 300 + 1));
  });

  testWidgets('框架顶栏/标签栏＋我的页＋设置页：360x640 双主题无溢出', (tester) async {
    _setView(tester, const Size(360, 640));
    for (final mode in QfThemeMode.values) {
      final p = QfPalette(mode);
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              QfAppHeader(
                palette: p,
                title: '我的设备',
                probeColor: QfPalette.probeOk,
                probeBusy: false,
                hasUpdate: true,
                showAdmin: true,
                onProbeTap: () {},
                onUpdateTap: () {},
                onMenuAction: (_) {},
              ),
              const Expanded(child: SizedBox()),
              QfTabBar(palette: p, active: AppSlot.devices, onSelect: (_) {}),
            ],
          ),
        ),
      ));
      await tester.pump();
      expect(tester.takeException(), isNull);
      expect(find.text('设备'), findsOneWidget);
      expect(find.text('我的'), findsOneWidget);

      await tester.pumpWidget(MaterialApp(
        home: MePage(
          palette: p,
          currentVersion: '2.2.0',
          hasUpdate: false,
          updateVersion: null,
          rememberLine: '已记住此设备，30 天内不用再登录',
          fallbackUser: 'qfverify230a',
          fetchPoints: () async => null,
          onOpenSettings: () {},
          onCheckUpdate: () {},
          onAccountAction: () {},
          onLogout: () {},
        ),
      ));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(tester.takeException(), isNull);
      expect(find.text('使用时长'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('退出账号'), 160);
      expect(find.text('退出账号').hitTestable(), findsOneWidget);
      expect(tester.takeException(), isNull);

      await tester.pumpWidget(MaterialApp(
        home: SettingsPage(
          palette: p,
          themeChoice: ThemeChoice.followSystem,
          rememberDevice: true,
          rememberPassword: false,
          currentVersion: '2.2.0',
          onThemeChoice: (_) {},
          onToggleRememberDevice: (_) {},
          onToggleRememberPassword: (_) {},
          onCheckUpdate: () {},
          onOpenTerms: () {},
          onLogout: () {},
        ),
      ));
      await tester.pump();
      expect(tester.takeException(), isNull);
      expect(find.text('记住账号密码'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('用户协议与隐私说明'), 160);
      expect(find.text('用户协议与隐私说明'), findsOneWidget);
    }
  });

  testWidgets('旋转：锁页竖→横状态不丢（设备列表还在）、布局不崩', (tester) async {
    _setView(tester, const Size(360, 640));
    LockClient.resetMock();
    await tester.pumpWidget(MaterialApp(
        home: LockPage(
            palette: QfPalette(QfThemeMode.dark),
            onNeedLogin: () {},
            client: LockClient(mock: true))));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byType(Switch), findsWidgets);
    final before = find.byType(Switch).evaluate().length;
    // 旋转到横屏
    tester.view.physicalSize = const Size(640, 360);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(tester.takeException(), isNull);
    expect(find.byType(Switch).evaluate().length, before);
  });

  group('主题裁决 resolveThemeMode', () {
    test('手动选过：永远听用户的（与系统深浅无关）', () {
      expect(
          resolveThemeMode(
              pref: 'dark', platformBrightness: Brightness.light),
          QfThemeMode.dark);
      expect(
          resolveThemeMode(
              pref: 'light', platformBrightness: Brightness.dark),
          QfThemeMode.light);
    });

    test('旧存值 blue 读兼容为固定浅色（不丢用户偏好）', () {
      expect(
          resolveThemeMode(
              pref: 'blue', platformBrightness: Brightness.dark),
          QfThemeMode.light);
      expect(
          resolveThemeMode(
              pref: 'blue', platformBrightness: Brightness.light),
          QfThemeMode.light);
    });

    test('没选过：跟随系统（深→深色、浅→浅色）', () {
      expect(
          resolveThemeMode(pref: null, platformBrightness: Brightness.dark),
          QfThemeMode.dark);
      expect(
          resolveThemeMode(pref: null, platformBrightness: Brightness.light),
          QfThemeMode.light);
      expect(
          resolveThemeMode(pref: '', platformBrightness: Brightness.dark),
          QfThemeMode.dark);
    });

    test('显式 system 跟随系统亮度，不被当成固定浅色', () {
      expect(
          resolveThemeMode(
              pref: 'system', platformBrightness: Brightness.dark),
          QfThemeMode.dark);
      expect(
          resolveThemeMode(
              pref: 'system', platformBrightness: Brightness.light),
          QfThemeMode.light);
    });
  });

  test('积分模型不受适配影响（回归锚点）', () {
    final info = PointsInfo.parse(
        '{"user":"u","points":3,"totalSeconds":21600,"daysUsed":2,"displayText":"使用该软件已经2天"}');
    expect(info.displayText, '使用该软件已经2天');
    expect(info.points, 3);
  });
}
