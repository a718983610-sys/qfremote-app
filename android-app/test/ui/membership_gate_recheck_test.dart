import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/license.dart';
import 'package:qfremote/ui/license_gate.dart';
import 'package:qfremote/ui/settings_page.dart';
import 'package:qfremote/ui/theme.dart';

void main() {
  void noExternal() => throw StateError('external callbacks forbidden in UI test');
  Future<void> showGate(WidgetTester t, String code, {int? trial}) async {
    final decision=LicenseDecision(allow:false,code:code,trialExpiresMs:trial);
    await t.pumpWidget(MaterialApp(home: LicenseGatePage(
      palette:const QfPalette(QfThemeMode.light),username:'本地测试用户',
      copy:gateCopyFor(decision)!,decisionCode:decision.code,
      onClaim: (_) async => throw StateError('claims disabled'),onPurchase:noExternal,
      onAppeal:noExternal,onSupport:noExternal,onLogout:noExternal,onRecheck:noExternal)));
    await t.pumpAndSettle();
  }
  testWidgets('G1 frozen product page: controls and gate retained', (t) async {
    await showGate(t,'G1');
    expect(find.text('尚未激活'),findsOneWidget);
    expect(find.text('G1'),findsOneWidget);
    expect(find.text('领取密钥'),findsOneWidget);
    expect(find.text('前往购买',skipOffstage:false),findsOneWidget);
    expect(find.text('提交申诉'),findsNothing);
  });
  testWidgets('G1 contract: ordinary plans are not a single lifetime price', (t) async {
    await showGate(t,'G1');
    final body=t.widget<Text>(find.text(gateCopyFor(const LicenseDecision(allow:false,code:'G1'))!.body)).data!;
    expect(body,contains('1 天 2 元')); expect(body,contains('7 天 6 元'));
    expect(body,contains('30 天 9.9 元'));expect(body,contains('永久套餐已下架'));
    expect(body,isNot(contains('或永久 18 元')));
    expect(body,isNot(contains('一次性付费版本')));
  });
  testWidgets('G2 contract: date and shared mobile quota rendered', (t) async {
    final ts=DateTime(2030,3,9,12).millisecondsSinceEpoch;
    await showGate(t,'G2',trial:ts);
    final body=t.widget<Text>(find.textContaining('3 天免费试用已于')).data!;
    expect(body,contains('2030 年 3 月 9 日'));
    expect(body,contains('2 台电脑'));expect(body,contains('Android、iPhone、iPad 共用 2 台'));
    expect(body,isNot(contains('一部手机')));
  });
  testWidgets('G2 purchase and support are real controls but not invoked', (t) async {
    await showGate(t,'G2');
    expect(find.text('试用已到期'),findsOneWidget);
    expect(find.text('G2'),findsOneWidget);
    expect(find.text('前往购买',skipOffstage:false),findsOneWidget);
    expect(find.text('咨询智能客服',skipOffstage:false),findsOneWidget);
    expect(find.text('领取密钥'),findsOneWidget);
  });
  testWidgets('settings: real theme picker follows dark -> light -> system', (t) async {
    ThemeChoice current=ThemeChoice.followSystem; final changes=<ThemeChoice>[];
    await t.pumpWidget(StatefulBuilder(builder:(context,update) {
      final dark=current==ThemeChoice.dark;
      return MaterialApp(theme:QfTheme.light(),darkTheme:QfTheme.dark(),
       themeMode: dark ? ThemeMode.dark:ThemeMode.light,
       home:SettingsPage(palette:QfPalette(dark ? QfThemeMode.dark:QfThemeMode.light),
       themeChoice:current,rememberDevice:false,rememberPassword:false,
       currentVersion:'3.0.0',onThemeChoice:(v)=>update((){current=v;changes.add(v);}),
       onToggleRememberDevice:(_)=>noExternal(),onToggleRememberPassword:(_)=>noExternal(),
       onCheckUpdate:noExternal,onOpenTerms:noExternal,onLogout:noExternal));
    }));
    await t.pumpAndSettle(); expect(find.text('跟随系统深浅'),findsOneWidget);
    for(final item in [(ThemeChoice.dark,'深色','黑底白字'),(ThemeChoice.light,'浅色','白底黑字'),(ThemeChoice.followSystem,'跟随系统','跟随系统深浅')]){
      await t.tap(find.text('深色模式')); await t.pumpAndSettle();
      final choice=find.descendant(of:find.byType(AlertDialog),matching:find.text(item.$2));
      expect(choice,findsOneWidget); await t.tap(choice); await t.pumpAndSettle();
      expect(find.byType(AlertDialog),findsNothing); expect(find.text(item.$3),findsOneWidget);
      final pal=QfPalette(item.$1==ThemeChoice.dark?QfThemeMode.dark:QfThemeMode.light);
      expect(t.widget<Scaffold>(find.byType(Scaffold)).backgroundColor,pal.pageColor);
    }
    expect(changes,[ThemeChoice.dark,ThemeChoice.light,ThemeChoice.followSystem]);
    expect(t.takeException(),isNull);
  });
}
