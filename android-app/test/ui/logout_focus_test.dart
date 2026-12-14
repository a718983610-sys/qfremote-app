import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/logout_confirm.dart';
import 'package:qfremote/ui/theme.dart';

const _entry = Key('logout-test-entry');

Future<void> _screen(
  WidgetTester t,
  VoidCallback onLogout, {
  ValueNotifier<bool>? visible,
}) async {
  final entry = Builder(
    builder: (context) => TextButton(
      key: _entry,
      onPressed: () => confirmAndLogout(
        context,
        palette: const QfPalette(QfThemeMode.light),
        onLogout: onLogout,
      ),
      child: const Text('账号操作'),
    ),
  );
  await t.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: Center(
          child: visible == null
              ? entry
              : ValueListenableBuilder<bool>(
                  valueListenable: visible,
                  builder: (_, show, _) => show ? entry : const SizedBox(),
                ),
        ),
      ),
    ),
  );
}

void main() {
  testWidgets('回车默认取消，只有移到退出后才确认', (t) async {
    var calls = 0;
    await _screen(t, () => calls++);
    await t.tap(find.byKey(_entry));
    await t.pumpAndSettle();
    expect(Focus.of(t.element(find.text('取消'))).hasFocus, isTrue);
    await t.sendKeyEvent(LogicalKeyboardKey.enter);
    await t.pumpAndSettle();
    expect(find.text(kLogoutConfirmText), findsNothing);
    expect(calls, 0);
    await t.tap(find.byKey(_entry));
    await t.pumpAndSettle();
    await t.sendKeyEvent(LogicalKeyboardKey.tab);
    await t.pumpAndSettle();
    expect(Focus.of(t.element(find.text('退出'))).hasFocus, isTrue);
    await t.sendKeyEvent(LogicalKeyboardKey.enter);
    await t.pumpAndSettle();
    expect(calls, 1);
  });

  testWidgets('同一入口同帧重复触发，取消一次后不再叠第二个确认框', (t) async {
    var calls = 0;
    await _screen(t, () => calls++);
    final open = t.widget<TextButton>(find.byKey(_entry)).onPressed!;
    open();
    open();
    await t.pumpAndSettle();
    await t.tap(find.text('取消').last);
    await t.pumpAndSettle();
    expect(find.text(kLogoutConfirmText), findsNothing);
    expect(calls, 0);
  });

  testWidgets('原入口已离开时不能对新页面调用旧回调', (t) async {
    var calls = 0;
    final visible = ValueNotifier(true);
    addTearDown(visible.dispose);
    await _screen(t, () => calls++, visible: visible);
    await t.tap(find.byKey(_entry));
    await t.pumpAndSettle();
    visible.value = false;
    await t.pump();
    await t.tap(find.text('退出'));
    await t.pumpAndSettle();
    expect(find.text(kLogoutConfirmText), findsNothing);
    expect(calls, 0);
  });

  testWidgets('弹窗正在退出时，延迟的第二次取消不能弹出原页面', (t) async {
    var calls = 0;
    await _screen(t, () => calls++);
    await t.tap(find.byKey(_entry));
    await t.pumpAndSettle();
    final cancel = t.widget<TextButton>(find.widgetWithText(TextButton, '取消')).onPressed!;
    cancel();
    cancel();
    await t.pumpAndSettle();
    expect(find.byKey(_entry), findsOneWidget);
    expect(find.text(kLogoutConfirmText), findsNothing);
    expect(calls, 0);
  });
}
