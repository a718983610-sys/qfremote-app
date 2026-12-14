import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/core/widgets.dart';

void main() {
  testWidgets('设备同步错误单独读出，重试按钮不并入状态播报', (tester) async {
    final status = ValueNotifier((message: '设备列表加载失败', retrying: false));
    addTearDown(status.dispose);
    var retries = 0;
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(splashFactory: NoSplash.splashFactory),
        home: Scaffold(
          body: ValueListenableBuilder(
            valueListenable: status,
            builder: (_, state, _) => QfErrorView(
              message: state.message,
              retrying: state.retrying,
              onRetry: () => retries++,
            ),
          ),
        ),
      ),
    );

    final failure = tester.getSemantics(find.text(status.value.message));
    final retry = tester.getSemantics(find.text('重试'));
    expect(failure.getSemanticsData().flagsCollection.isLiveRegion, isTrue);
    expect(failure.label, status.value.message);
    expect(retry.id, isNot(failure.id));
    expect(retry.getSemanticsData().flagsCollection.isLiveRegion, isFalse);
    await tester.tap(find.text('重试'));
    expect(retries, 1);

    status.value = (message: '无法核实设备状态', retrying: true);
    await tester.pump();
    expect(find.bySemanticsLabel('设备列表加载失败'), findsNothing);
    final updated = tester.getSemantics(find.text(status.value.message));
    expect(updated.getSemanticsData().flagsCollection.isLiveRegion, isTrue);
    expect(updated.label, status.value.message);
    expect(
      tester.widget<OutlinedButton>(find.byType(OutlinedButton)).onPressed,
      isNull,
    );
  });

  testWidgets('部分设备刷新失败独立读出，恢复后释放旧提示', (tester) async {
    const warning = '部分设备信息未更新';
    final status = ValueNotifier<String?>(null);
    addTearDown(status.dispose);
    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(splashFactory: NoSplash.splashFactory),
        home: Scaffold(
          body: Column(
            children: [
              ValueListenableBuilder(
                valueListenable: status,
                builder: (_, text, _) => text == null
                    ? const SizedBox.shrink()
                    : QfOfflineBanner(message: text),
              ),
              const Text('客厅电脑'),
            ],
          ),
        ),
      ),
    );

    expect(find.bySemanticsLabel(warning), findsNothing);
    status.value = warning;
    await tester.pump();
    final banner = tester.getSemantics(find.text(warning));
    final device = tester.getSemantics(find.text('客厅电脑'));
    expect(banner.getSemanticsData().flagsCollection.isLiveRegion, isTrue);
    expect(banner.label, warning);
    expect(device.id, isNot(banner.id));

    status.value = null;
    await tester.pump();
    expect(find.bySemanticsLabel(warning), findsNothing);
    expect(find.bySemanticsLabel('客厅电脑'), findsOneWidget);
  });
}
