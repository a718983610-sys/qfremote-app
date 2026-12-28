import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/license.dart';
import 'package:qfremote/core/slot_nav.dart';
import 'package:qfremote/services/points.dart';
import 'package:qfremote/ui/adaptive_shell.dart';
import 'package:qfremote/ui/core/adaptive.dart';
import 'package:qfremote/ui/core/widgets.dart';
import 'package:qfremote/ui/frame.dart';
import 'package:qfremote/ui/license_gate.dart';
import 'package:qfremote/ui/license_section.dart';
import 'package:qfremote/ui/logout_confirm.dart';
import 'package:qfremote/ui/me_page.dart';
import 'package:qfremote/ui/overlays.dart';
import 'package:qfremote/ui/reduced_motion.dart';
import 'package:qfremote/ui/theme.dart';

const _light = QfPalette(QfThemeMode.light);
const _dark = QfPalette(QfThemeMode.dark);
Never _noAction() => throw StateError('No external actions in this fixture');

Future<void> _mount(
  WidgetTester t,
  Widget body, {
  Size size = const Size(320, 640),
  double scale = 2,
  bool dark = false,
  EdgeInsets padding = EdgeInsets.zero,
}) async {
  t.view.physicalSize = size;
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  await t.pumpWidget(
    MaterialApp(
      theme: dark ? QfTheme.dark() : QfTheme.light(),
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(
          textScaler: TextScaler.linear(scale),
          padding: padding,
          viewPadding: padding,
        ),
        child: child!,
      ),
      home: Scaffold(body: body),
    ),
  );
  await t.pumpAndSettle();
}

MePage _profile(QfPalette palette, {VoidCallback? openSettings}) => MePage(
  inAppShell: openSettings != null,
  palette: palette,
  currentVersion: '3.0.0',
  buildNumber: '30000',
  hasUpdate: false,
  updateVersion: null,
  rememberLine: '未记住此设备，下次打开需要重新登录',
  fallbackUser: '本地用户',
  fetchPoints: () async =>
      const PointsInfo(displayText: null, points: 123456789, daysUsed: 5273),
  onOpenSettings: openSettings ?? _noAction,
  onCheckUpdate: _noAction,
  onAccountAction: _noAction,
  onLogout: _noAction,
);

void main() {
  testWidgets('主壳我的页：一个品牌顶栏，设置可达，菜单选中后收起', (t) async {
    var settings = 0;
    final actions = <String>[];
    final history = NavHistoryController();
    addTearDown(history.dispose);
    await _mount(
      t,
      QfAdaptiveShell(
        kind: QfLayoutKind.compact,
        form: QfPageForm.single,
        history: history,
        active: AppSlot.me,
        onSelect: (_, {bool recordHistory = true}) => _noAction(),
        palette: _light,
        chromeVisible: true,
        header: QfAppHeader(
          palette: _light,
          title: '我的',
          probeColor: QfPalette.probeOk,
          probeBusy: false,
          hasUpdate: true,
          showAdmin: false,
          onProbeTap: _noAction,
          onUpdateTap: _noAction,
          onMenuAction: actions.add,
        ),
        content: _profile(_light, openSettings: () => settings++),
        tabBar: QfTabBar(
          palette: _light,
          active: AppSlot.me,
          onSelect: (_) => _noAction(),
        ),
      ),
      padding: const EdgeInsets.only(top: 24, bottom: 16),
    );
    // 顶栏一个标题，底部一个同名标签，不再叠一个原生子页标题。
    expect(find.text('我的'), findsNWidgets(2));
    expect(find.byTooltip('检测服务器连接'), findsOneWidget);
    await t.ensureVisible(find.text('设置'));
    await t.tap(find.text('设置'));
    expect(settings, 1);
    await t.tap(find.byTooltip('更多'));
    await t.pumpAndSettle();
    await t.tap(find.text('论坛'));
    await t.pumpAndSettle();
    expect(actions, ['forum']);
    expect(find.text('论坛'), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('离线重试已停止时，标题不再显示正在重试', (t) async {
    await _mount(
      t,
      const OfflineView(
        palette: _dark,
        secondsLeft: 0,
        attempts: 10,
        autoRetryStopped: true,
        onRetryNow: _noAction,
      ),
      dark: true,
    );
    expect(find.textContaining('已停止自动重试'), findsOneWidget);
    expect(find.textContaining('正在重试'), findsNothing);
  });

  testWidgets('我的：窄屏大字的使用时长、积分和更新按钮均保留', (t) async {
    await _mount(t, _profile(_light));
    expect(t.takeException(), isNull);
    expect(find.text('已经 14 年 163 天'), findsOneWidget);
    expect(t.getSize(find.text('使用时长')).width, greaterThanOrEqualTo(128));
    await t.scrollUntilVisible(find.text('检查更新'), 200);
    expect(find.textContaining('构建 30000'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  for (final dark in [false, true]) {
    testWidgets('权益对比：标配抽屉，横竖屏动态限高，结尾可达，关闭不触发业务 dark=$dark', (t) async {
      await _mount(
        t,
        _profile(dark ? _dark : _light),
        dark: dark,
        scale: 1.3,
        size: const Size(390, 780),
        padding: const EdgeInsets.only(bottom: 24),
      );
      await t.scrollUntilVisible(find.text('普通与 Pro 权益对比'), 160);
      await t.tap(find.text('普通与 Pro 权益对比'));
      await t.pumpAndSettle();
      expect(find.byType(QfSheetHandle), findsOneWidget);
      expect(find.byType(CloseButton), findsOneWidget);
      // The sheet is a separate route; verify the scaler at its actual content.
      final sheetClose = find.byType(CloseButton);
      expect(MediaQuery.textScalerOf(t.element(sheetClose)).scale(20), closeTo(26, 0.01));
      t.view.physicalSize = const Size(900, 320);
      await t.pumpAndSettle();
      expect(MediaQuery.textScalerOf(t.element(sheetClose)).scale(20), closeTo(26, 0.01));
      final sheet = t.getSize(find.byType(BottomSheet));
      expect(sheet.height, lessThanOrEqualTo(288.1));
      // BottomSheet 外层是对齐到屏幕底部的全宽容器；实测的是 20dp 双边内距之间的正文。
      final end = find.textContaining('本页只说明权益', findRichText: true);
      final scrollable = find.descendant(
        of: find.byType(BottomSheet),
        matching: find.byType(ListView),
      );
      expect(t.getSize(scrollable).width, lessThanOrEqualTo(600));
      expect(t.getCenter(scrollable).dx, closeTo(450, 1));
      await t.drag(scrollable, const Offset(0, -1800));
      await t.pumpAndSettle();
      expect(t.getBottomLeft(end).dy, lessThanOrEqualTo(320 - 24));
      await t.tap(find.byType(CloseButton));
      await t.pumpAndSettle();
      expect(find.byType(BottomSheet), findsNothing);
      expect(t.takeException(), isNull);
    });
  }

  testWidgets('试用提示大字：说明不被购买按钮挤成单字列', (t) async {
    await _mount(
      t,
      const SingleChildScrollView(
        child: Padding(
          padding: EdgeInsets.symmetric(horizontal: 16),
          child: TrialBar(
            palette: _light,
            text: '试用剩余 2 天',
            onPurchase: _noAction,
          ),
        ),
      ),
    );
    expect(t.getSize(find.textContaining('试用结束后')).width, greaterThan(175));
    expect(t.takeException(), isNull);
  });

  testWidgets('许可区：长状态标记可换行，大字输入框和账单值可读', (t) async {
    await _mount(
      t,
      SingleChildScrollView(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: LicenseSection(
            palette: _dark,
            fetchLicense: () async =>
                const LicenseMe(displayStatus: '等待更新账户信息，请稍后重试'),
            onBind: (_) async => _noAction(),
            onClaim: (_) async => _noAction(),
            onPurchase: _noAction,
            onStatusQuery: _noAction,
          ),
        ),
      ),
      dark: true,
    );
    expect(t.takeException(), isNull);
    for (final field in find.byType(TextField).evaluate()) {
      expect(
        (field.renderObject as RenderBox).size.width,
        greaterThanOrEqualTo(200),
      );
    }
    final field = find.byType(TextField).first;
    await t.ensureVisible(field);
    await t.enterText(field, 'DEMO');
    await t.pumpAndSettle();
    t.view.physicalSize = const Size(900, 500);
    await t.pumpAndSettle();
    expect(t.widget<TextField>(field).controller!.text, 'DEMO');
    expect(t.widget<TextField>(field).focusNode!.hasFocus, isTrue);
    expect(t.takeException(), isNull);
  });

  testWidgets('许可拦截面：窄屏支持咨询与退出，互不挤压', (t) async {
    final copy = gateCopyFor(const LicenseDecision(allow: false, code: 'G3'))!;
    await _mount(
      t,
      LicenseGatePage(
        palette: _light,
        username: '测试',
        copy: copy,
        onClaim: null,
        onPurchase: _noAction,
        onAppeal: _noAction,
        onSupport: _noAction,
        onLogout: _noAction,
        onRecheck: _noAction,
      ),
      size: const Size(280, 540),
    );
    await t.scrollUntilVisible(find.text('退出账号'), 180);
    expect(t.takeException(), isNull);
    expect(find.text('咨询智能客服'), findsOneWidget);
    expect(t.getRect(find.text('退出账号')).right, lessThanOrEqualTo(280));
  });

  for (final empty in [true, false]) {
    testWidgets('设备页：短屏横向可滚至操作，不遮挡 empty=$empty', (t) async {
      var calls = 0;
      await _mount(
        t,
        empty
            ? QfEmptyState(
                title: '暂无设备',
                hint: '登录后，你的设备会出现在这里。',
                action: QfOutlinedButton(
                  label: '立即同步',
                  onPressed: () => calls++,
                ),
              )
            : QfErrorView(message: '暂时无法读取设备列表，请稍后重试', onRetry: () => calls++),
        size: const Size(568, 120),
      );
      expect(t.takeException(), isNull);
      final action = find.text(empty ? '立即同步' : '重试');
      await t.ensureVisible(action);
      await t.pumpAndSettle();
      await t.tap(action);
      expect(calls, 1);
    });
  }

  testWidgets('退出确认：短屏大字可查阅正文，取消不退出', (t) async {
    await _mount(
      t,
      Builder(
        builder: (context) => TextButton(
          onPressed: () =>
              confirmAndLogout(context, palette: _dark, onLogout: _noAction),
          child: const Text('打开确认'),
        ),
      ),
      dark: true,
      size: const Size(560, 250),
    );
    await t.tap(find.text('打开确认'));
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    expect(find.text(kLogoutConfirmText), findsOneWidget);
    await t.tap(find.text('取消'));
    await t.pumpAndSettle();
    expect(find.byType(AlertDialog), findsNothing);
  });

  testWidgets('底栏选中语义正确，四格完整可点击', (t) async {
    final selection = <AppSlot>[];
    await _mount(
      t,
      Align(
        alignment: Alignment.bottomCenter,
        child: QfTabBar(
          palette: _light,
          active: AppSlot.files,
          onSelect: selection.add,
        ),
      ),
    );
    final files = t.getSemantics(find.text('文件'));
    expect(files.flagsCollection.isSelected, Tristate.isTrue);
    for (final name in ['首页', '文件', '设备', '我的']) {
      await t.tap(find.text(name));
    }
    expect(selection, [
      AppSlot.home,
      AppSlot.files,
      AppSlot.devices,
      AppSlot.me,
    ]);
    expect(t.takeException(), isNull);
  });
}
