import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/core/action_row.dart';

void main() {
  testWidgets('long action stays bounded and leaves room for content', (t) async {
    final controller = TextEditingController(text: '本机草稿');
    final focus = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focus.dispose);
    t.view.physicalSize = const Size(800, 600);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    var taps = 0;
    const fieldKey = Key('row-field');
    const buttonKey = Key('row-action');
    Widget harness(double scale, bool wrapValue) => MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(scale)),
        child: child!,
      ),
      home: Scaffold(
        body: Center(
          child: SizedBox(
            width: 360,
            child: QfActionRow(
              wrapValue: wrapValue,
              content: TextField(key: fieldKey, controller: controller, focusNode: focus),
              action: OutlinedButton(
                key: buttonKey,
                onPressed: () => taps++,
                child: const Text('这是一条需要完整换行显示的操作按钮文字'),
              ),
            ),
          ),
        ),
      ),
    );
    await t.pumpWidget(harness(1, false));
    await t.pumpAndSettle();
    final field = find.byKey(fieldKey);
    final button = find.byKey(buttonKey);
    expect(t.getSize(button).width, lessThanOrEqualTo(216));
    expect(t.getSize(field).width, greaterThan(100));
    expect(t.getRect(field).right, lessThan(t.getRect(button).left));
    expect(t.takeException(), isNull);

    await t.tap(field);
    await t.pump();
    expect(focus.hasFocus, isTrue);
    await t.pumpWidget(harness(2, false));
    await t.pumpAndSettle();
    expect(MediaQuery.textScalerOf(t.element(button)).scale(16), 32);
    expect(t.getRect(field).bottom, lessThan(t.getRect(button).top));
    expect(controller.text, '本机草稿');
    expect(focus.hasFocus, isTrue);
    expect(t.takeException(), isNull);
    await t.tap(button);
    expect(taps, 1);

    await t.pumpWidget(harness(1, true));
    await t.pumpAndSettle();
    expect(t.getSize(button).width, lessThanOrEqualTo(180));
    expect(t.getSize(field).width, greaterThan(100));
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox.shrink());
  });
}
