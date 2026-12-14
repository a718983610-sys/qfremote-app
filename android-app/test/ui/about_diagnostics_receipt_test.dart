import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/about.dart';
import 'package:qfremote/ui/theme.dart';

const _copied = '诊断信息已复制';
Finder get _button => find.byIcon(Icons.copy_all_outlined);

void _clipboard(WidgetTester tester, List<String> writes, {bool fail = false}) {
  final messenger = tester.binding.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
    if (call.method != 'Clipboard.setData') return null;
    writes.add((call.arguments as Map)['text'] as String);
    if (fail) {
      throw PlatformException(code: 'blocked', message: 'private detail');
    }
    return null;
  });
  addTearDown(() {
    messenger.setMockMethodCallHandler(SystemChannels.platform, null);
  });
}

Future<void> _open(
  WidgetTester tester,
  Future<String> Function() diagnostics,
) async {
  final deps = AboutDeps(
    currentVersion: '3.0.0',
    palette: QfPalette(QfThemeMode.light),
    probeNow: () async => throw StateError('unexpected network'),
    checkUpdate: () async => null,
    download: (_, _) async => throw StateError('unexpected download'),
    openInstaller: (_) async => throw StateError('unexpected installer'),
    diagnosticsText: diagnostics,
  );
  await tester.pumpWidget(
    MaterialApp(
      theme: ThemeData(splashFactory: NoSplash.splashFactory),
      home: Scaffold(
        body: Builder(
          builder: (context) => TextButton(
            onPressed: () => showQfAboutDialog(context, deps),
            child: const Text('打开关于'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('打开关于'));
  await tester.pumpAndSettle();
  await tester.ensureVisible(_button);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('退出关于后旧诊断不得写剪贴板，等待中重复点也不重读', (tester) async {
    final writes = <String>[];
    _clipboard(tester, writes);
    final read = Completer<String>();
    var calls = 0;
    await _open(tester, () {
      calls++;
      return read.future;
    });
    await tester.tap(_button);
    await tester.pump();
    await tester.tap(_button);
    await tester.pump();
    tester.state<NavigatorState>(find.byType(Navigator)).pop<void>();
    await tester.pumpAndSettle();
    read.complete('old fixture');
    await tester.pumpAndSettle();
    expect(writes, isEmpty);
    expect(calls, 1);
    expect(find.text(_copied), findsNothing);
  });

  testWidgets('系统复制失败给可重试的固定反馈，不把异常文字回显', (tester) async {
    final writes = <String>[];
    _clipboard(tester, writes, fail: true);
    await _open(tester, () async => 'fixture');
    await tester.tap(_button);
    await tester.pumpAndSettle();
    expect(writes, ['fixture']);
    expect(find.text('未能复制诊断信息，请重试。'), findsOneWidget);
    expect(find.text('private detail'), findsNothing);
    expect(find.text(_copied), findsNothing);
    expect(find.text('复制诊断信息'), findsOneWidget);
  });

  testWidgets('空诊断不覆盖本地剪贴板，重试取得回执才提示成功', (tester) async {
    final writes = <String>[];
    _clipboard(tester, writes);
    var value = '  ';
    await _open(tester, () async => value);
    await tester.tap(_button);
    await tester.pumpAndSettle();
    expect(writes, isEmpty);
    expect(find.text('没有可复制的诊断信息。'), findsOneWidget);
    expect(find.text(_copied), findsNothing);
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    value = 'new fixture';
    await tester.tap(_button);
    await tester.pumpAndSettle();
    expect(writes, ['new fixture']);
    expect(find.text(_copied), findsOneWidget);
  });
}
