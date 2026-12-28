import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/core/adaptive.dart';

Future<void> _back(WidgetTester tester) async {
  await tester.binding.handlePopRoute();
  await tester.pump();
}

void main() {
  testWidgets('前一次页内后退未完成时，不重复触发异步兜底', (tester) async {
    final history = NavHistoryController()..push('devices');
    addTearDown(history.dispose);
    final receipt = Completer<void>();
    var started = 0;
    Future<void> fallback() {
      started++;
      return receipt.future;
    }

    Future<void> build(String label) => tester.pumpWidget(
      MaterialApp(
        home: SystemBackGate(
          history: history,
          onFallback: fallback,
          child: Text(label),
        ),
      ),
    );
    await build('待回退');
    await _back(tester);
    expect(started, 1);
    // 画面在这次返回回执前也可能重绘，不能因此丢掉正在执行的状态。
    await build('等待回执');
    await _back(tester);
    await _back(tester);
    expect(started, 1);

    receipt.complete();
    await tester.pump();
    await _back(tester);
    expect(started, 2);
    expect(history.current, 'devices');
  });

  testWidgets('兜底等待时，较高优先的本地拦截与槽历史仍能处理', (tester) async {
    final history = NavHistoryController()..push('devices');
    addTearDown(history.dispose);
    final receipt = Completer<void>();
    var started = 0;
    var intercepted = 0;
    var overlay = false;
    await tester.pumpWidget(
      MaterialApp(
        home: SystemBackGate(
          history: history,
          onIntercept: () {
            if (!overlay) return false;
            intercepted++;
            return true;
          },
          onFallback: () {
            started++;
            return receipt.future;
          },
          child: const Text('返回测试'),
        ),
      ),
    );
    await _back(tester);
    expect(started, 1);
    history.push('files');
    overlay = true;
    await _back(tester);
    expect(intercepted, 1);
    expect(history.current, 'files');
    overlay = false;
    await _back(tester);
    expect(history.current, 'devices');
    expect(started, 1);

    receipt.complete();
    await tester.pump();
    expect(tester.takeException(), isNull);
  });
}
