import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/logout_confirm.dart';
import 'package:qfremote/ui/me_page.dart';
import 'package:qfremote/ui/settings_page.dart';
import 'package:qfremote/ui/theme.dart';

void main() {
  final palette = QfPalette(QfThemeMode.light);

  testWidgets('记住密码写入失败时开关保持关闭，后续操作可重试', (tester) async {
    tester.view.physicalSize = const Size(640, 1200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    var count = 0;
    await tester.pumpWidget(MaterialApp(
      home: SettingsPage(
        palette: palette,
        themeChoice: ThemeChoice.followSystem,
        rememberDevice: false,
        rememberPassword: false,
        currentVersion: '2.2.0',
        onThemeChoice: (_) {},
        onToggleRememberDevice: (_) {},
        onToggleRememberPassword: (value) async {
          expect(value, isTrue);
          if (++count == 1) throw StateError('write failed');
        },
        onCheckUpdate: () {},
        onOpenTerms: () {},
        onLogout: () {},
      ),
    ));
    await tester.pump();
    final toggle = find.byType(Switch).at(1);
    await tester.ensureVisible(toggle);
    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(count, 1);
    expect(tester.widget<Switch>(toggle).value, isFalse);
    expect(find.textContaining('登录存储异常'), findsOneWidget);
    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(count, 2);
    expect(tester.widget<Switch>(toggle).value, isTrue);
  });

  test('确认文案与站长拟稿逐字一致', () {
    expect(kLogoutConfirmText, '退出后将清除本机保存的登录信息，下次使用需重新登录。是否继续？');
  });

  Future<void> exerciseFlow(
    WidgetTester tester, {
    required int Function() logoutCalls,
  }) async {
    // 点入口 → 弹窗出现、文案逐字
    await tester.ensureVisible(find.text('退出账号'));
    await tester.tap(find.text('退出账号'));
    await tester.pumpAndSettle();
    expect(find.text(kLogoutConfirmText), findsOneWidget);
    expect(logoutCalls(), 0, reason: '弹窗未确认不得退出');
    // 取消 → 弹窗关、不退出
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(find.text(kLogoutConfirmText), findsNothing);
    expect(logoutCalls(), 0);
    // 再点 → 确认「退出」→ 收口恰好调用一次
    await tester.ensureVisible(find.text('退出账号'));
    await tester.tap(find.text('退出账号'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('退出'));
    await tester.pumpAndSettle();
    expect(logoutCalls(), 1);
  }

  testWidgets('我的页：退出先确认、确认才走手动退出收口', (tester) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    var calls = 0;
    await tester.pumpWidget(MaterialApp(
      home: MePage(
        palette: palette,
        currentVersion: '2.2.0',
        hasUpdate: false,
        updateVersion: null,
        rememberLine: '已记住此设备',
        fallbackUser: 'tester',
        fetchPoints: () async => null,
        onOpenSettings: () {},
        onCheckUpdate: () {},
        onAccountAction: () {},
        onLogout: () => calls++,
      ),
    ));
    await tester.pump();
    await exerciseFlow(tester, logoutCalls: () => calls);
  });

  testWidgets('设置页：退出入口同弹窗同文案、确认才走收口', (tester) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    var calls = 0;
    await tester.pumpWidget(MaterialApp(
      home: SettingsPage(
        palette: palette,
        themeChoice: ThemeChoice.followSystem,
        rememberDevice: true,
        rememberPassword: true,
        currentVersion: '2.2.0',
        onThemeChoice: (_) {},
        onToggleRememberDevice: (_) {},
        onToggleRememberPassword: (_) {},
        onCheckUpdate: () {},
        onOpenTerms: () {},
        onLogout: () => calls++,
      ),
    ));
    await tester.pump();
    await exerciseFlow(tester, logoutCalls: () => calls);
  });
}
