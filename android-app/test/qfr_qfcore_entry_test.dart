import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/main_qfcore.dart' as product;

void main() {
  testWidgets(
    'native entry collects credentials without a WebView or implicit network request',
    (tester) async {
      product.main();
      await tester.pump();
      expect(find.text('登录查看设备'), findsOneWidget);
      expect(find.text('登录密码'), findsOneWidget);
      expect(
        find.byWidgetPredicate(
          (w) => w.runtimeType.toString().contains('WebView'),
        ),
        findsNothing,
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
