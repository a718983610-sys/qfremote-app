import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/license.dart';
import 'package:qfremote/ui/license_gate.dart';
import 'package:qfremote/ui/license_section.dart';
import 'package:qfremote/ui/theme.dart';

void main() {
  void deny() => throw StateError('external capability disabled');
  const palette=QfPalette(QfThemeMode.light);
  for (final code in ['G3','G5']) {
    testWidgets('$code: device count is not a hard-coded single mobile slot', (t) async {
      final copy=gateCopyFor(LicenseDecision(allow:false,code:code))!;
      await t.pumpWidget(MaterialApp(home:LicenseGatePage(
        palette:palette,username:'本地测试用户',decisionCode:code,copy:copy,
        onClaim:copy.hasClaimBox?(_)async=>throw StateError('no claim'):null,
        onPurchase:deny,onAppeal:deny,onSupport:deny,onLogout:deny,onRecheck:deny,
        onRebind:code=='G3'?deny:null)));
      await t.pumpAndSettle();
      final body=t.widget<Text>(find.text(copy.body)).data!;
      expect(body,isNot(contains('一部手机')));
      expect(body,contains('具体可用名额以账号显示为准'));
      expect(find.text(code=='G3'?'设备名额已满':'密钥已过期'),findsOneWidget);
      expect(find.text('前往购买',skipOffstage:false),findsOneWidget);
      expect(find.text('申诉换绑设备',skipOffstage:false),code=='G3'?findsOneWidget:findsNothing);
    });
  }
  for (final limit in [1,2]) {
    testWidgets('binding text is neutral; account maximum $limit is displayed unchanged', (t) async {
      await t.pumpWidget(MaterialApp(home:Scaffold(body:SingleChildScrollView(child:LicenseSection(
        palette:palette,
        fetchLicense:() async=>LicenseMe(slotsVerified:true,slotsPc:0,slotsPcMax:2,slotsMobile:0,slotsMobileMax:limit),
        onBind:(_)async=>throw StateError('no bind'),onClaim:(_)async=>throw StateError('no claim'),
        onPurchase:deny,onStatusQuery:deny)))));
      await t.pumpAndSettle();
      expect(find.text('电脑 0 / 2 · 移动设备 0 / $limit'),findsOneWidget);
      final help=t.widget<Text>(find.textContaining('把密钥粘贴到这里')).data!;
      expect(help,isNot(contains('一部手机')));
      expect(help,contains('具体可用名额以账号显示为准'));
    });
  }
}
