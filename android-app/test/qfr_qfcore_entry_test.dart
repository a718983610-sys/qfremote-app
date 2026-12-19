import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/main_qfcore.dart' as product;

void main() {
  testWidgets(
    'QFCore-only entry with no trusted source shows an unavailable state without opening a webview',
    (tester) async {
      product.main();
      await tester.pump();
      expect(find.text('远程连接尚未开放'), findsOneWidget);
      expect(find.textContaining('未连接任何设备'), findsOneWidget);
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
