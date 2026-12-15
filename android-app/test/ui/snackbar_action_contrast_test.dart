import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/theme.dart';

void main() {
  testWidgets('深色通告条的操作文字不能是黑字贴在近黑底上', (t) async {
    await t.pumpWidget(
      MaterialApp(
        theme: QfTheme.dark(),
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: const Text('已下载：qf.apk'),
                    action: SnackBarAction(label: '打开', onPressed: () {}),
                  ),
                );
              },
              child: const Text('show'),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.text('show'));
    await t.pump();
    final context = t.element(find.text('打开'));
    final theme = Theme.of(context);
    final resolved =
        theme.snackBarTheme.actionTextColor ?? theme.colorScheme.inversePrimary;
    expect(theme.snackBarTheme.backgroundColor, const Color(0xFF111113));
    expect(resolved, isNot(const Color(0xFF000000)));
    expect(ThemeData.estimateBrightnessForColor(resolved), Brightness.light);
  });
}
