import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/main.dart' as app;

// Neither a WebView cookie nor an old preference can select an account.
void main() {
  for (final size in [const Size(320, 568), const Size(740, 340)]) {
    testWidgets('native cold start, no implicit login at $size', (
      tester,
    ) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      app.main();
      await tester.pumpAndSettle();
      expect(find.byType(TextField), findsNWidgets(2));
      expect(find.text('登录查看设备'), findsOneWidget);
      expect(
        find.byWidgetPredicate(
          (w) => w.runtimeType.toString().contains('WebView'),
        ),
        findsNothing,
      );
      await tester.ensureVisible(find.text('登录'));
      await tester.tap(find.text('登录'));
      await tester.pumpAndSettle();
      expect(find.text('请输入账号和登录密码。'), findsOneWidget);
      await tester.ensureVisible(find.text('创建账号'));
      await tester.tap(find.text('创建账号'));
      await tester.pumpAndSettle();
      expect(find.text('注册并登录'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }
}
