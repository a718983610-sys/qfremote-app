import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter/material.dart' show OutlinedButton, SelectableText, TextButton;
import 'package:flutter/services.dart';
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

  testWidgets(
    'the unavailable product offers a separate manual Android release address',
    (tester) async {
      tester.view.physicalSize = const Size(320, 440);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      const bridge = MethodChannel('qfremote/bridge');
      final messenger = tester.binding.defaultBinaryMessenger;
      final bridgeCalls = <String>[];
      final clipboardWrites = <Object?>[];
      messenger.setMockMethodCallHandler(bridge, (call) async {
        bridgeCalls.add(call.method);
        return false;
      });
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          clipboardWrites.add(call.arguments);
        }
        return null;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(bridge, null);
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
      });
      product.main();
      await tester.pumpAndSettle();
      final shortcut = find.widgetWithText(OutlinedButton, '跳到 Android 官网发布说明');
      await tester.ensureVisible(shortcut);
      await tester.pumpAndSettle();
      expect(shortcut.hitTestable(), findsOneWidget);
      expect(tester.getSize(shortcut).height, greaterThanOrEqualTo(48));
      final reveal = find.widgetWithText(
        OutlinedButton,
        '手动查看 Android 版本、更新与卸载指引地址',
      );
      final address = find.byWidgetPredicate(
        (widget) =>
            widget is SelectableText &&
            widget.data == 'https://qfremote.top/download/#android',
      );
      final removal = find.byWidgetPredicate(
        (widget) =>
            widget is SelectableText &&
            widget.data == 'https://qfremote.top/download/#before-uninstall-android',
      );
      final update = find.byWidgetPredicate(
        (widget) =>
            widget is SelectableText &&
            widget.data == 'https://qfremote.top/download/#upgrade-android',
      );
      expect(update, findsNothing);
      expect(removal, findsNothing);
      expect(address, findsNothing);
      await tester.ensureVisible(reveal);
      final bounds = tester.getRect(reveal);
      expect(bounds.height, greaterThanOrEqualTo(48));
      expect(bounds.right, lessThanOrEqualTo(320));
      await tester.tap(reveal);
      await tester.pumpAndSettle();
      await tester.ensureVisible(address);
      expect(address.hitTestable(), findsOneWidget);
      await tester.ensureVisible(update);
      expect(update.hitTestable(), findsOneWidget);
      await tester.ensureVisible(removal);
      expect(removal.hitTestable(), findsOneWidget);
      expect(find.textContaining('不代表本机版本'), findsOneWidget);
      expect(find.text('https://qfremote.top/help/#contact'), findsNothing);
      final close = find.widgetWithText(
        TextButton,
        '收起此处 Android 指引地址',
      );
      await tester.ensureVisible(close);
      expect(tester.getRect(close).height, greaterThanOrEqualTo(48));
      await tester.tap(close);
      await tester.pumpAndSettle();
      expect(tester.widget<OutlinedButton>(reveal).focusNode?.hasFocus, isTrue);
      expect(reveal.hitTestable(), findsOneWidget);
      expect(address, findsNothing);
      expect(removal, findsNothing);
      expect(update, findsNothing);
      await tester.ensureVisible(shortcut);
      await tester.tap(shortcut);
      await tester.pumpAndSettle();
      final expanded = find.widgetWithText(
        OutlinedButton,
        '收起 Android 版本、更新与卸载指引地址',
      );
      expect(tester.widget<OutlinedButton>(expanded).focusNode?.hasFocus, isTrue);
      expect(expanded.hitTestable(), findsOneWidget);
      expect(address, findsOneWidget);
      expect(bridgeCalls, isEmpty);
      expect(clipboardWrites, isEmpty);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'installed version uses package metadata only on request and falls back honestly',
    (tester) async {
      const bridge = MethodChannel('qfremote/bridge');
      final messenger = tester.binding.defaultBinaryMessenger;
      final calls = <MethodCall>[];
      final writes = <Object?>[];
      messenger.setMockMethodCallHandler(bridge, (call) async {
        calls.add(call);
        if (calls.length == 1) {
          return {'versionName': '3.8.1', 'versionCode': 38019};
        }
        if (calls.length == 2) {
          return {'versionName': 'unknown', 'versionCode': -1};
        }
        return 'unexpected reply shape';
      });
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') writes.add(call.arguments);
        return null;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(bridge, null);
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
      });
      product.main();
      await tester.pumpAndSettle();
      expect(calls, isEmpty);
      final jump = find.widgetWithText(TextButton, '跳到本机版本按钮');
      final read = find.widgetWithText(OutlinedButton, '查看本机安装版本');
      await tester.ensureVisible(jump);
      expect(jump.hitTestable(), findsOneWidget);
      expect(tester.getSize(jump).height, greaterThanOrEqualTo(48));
      await tester.tap(jump);
      await tester.pumpAndSettle();
      expect(read.hitTestable(), findsOneWidget);
      expect(tester.widget<OutlinedButton>(read).focusNode!.hasFocus, isTrue);
      expect(calls, isEmpty);
      expect(writes, isEmpty);
      await tester.tap(read);
      await tester.pumpAndSettle();
      final version = find.byWidgetPredicate(
        (widget) =>
            widget is SelectableText &&
            widget.data == '本机安装版本：3.8.1；构建号：38019。',
      );
      expect(version, findsOneWidget);
      final editor = tester.widget<EditableText>(
        find.descendant(of: version, matching: find.byType(EditableText)),
      );
      expect(editor.readOnly, isTrue);
      expect(writes, isEmpty);
      await tester.ensureVisible(read);
      await tester.tap(read);
      await tester.pumpAndSettle();
      expect(find.text('本机安装版本：未读取；构建号：未读取。'), findsOneWidget);
      final toFeedback = find.widgetWithText(TextButton, '返回反馈准备说明');
      final toRelease = find.widgetWithText(TextButton, '返回 Android 版本与更新指引');
      await tester.ensureVisible(toFeedback);
      await tester.tap(toFeedback);
      await tester.pumpAndSettle();
      expect(tester.widget<TextButton>(jump).focusNode!.hasFocus, isTrue);
      expect(calls, hasLength(2));
      await tester.ensureVisible(toRelease);
      await tester.tap(toRelease);
      await tester.pumpAndSettle();
      final releaseGuide = find.widgetWithText(
        OutlinedButton,
        '手动查看 Android 版本、更新与卸载指引地址',
      );
      expect(tester.widget<OutlinedButton>(releaseGuide).focusNode!.hasFocus, isTrue);
      expect(calls, hasLength(2));
      expect(writes, isEmpty);
      final retry = find.widgetWithText(OutlinedButton, '重新读取本机安装版本');
      await tester.ensureVisible(retry);
      expect(retry.hitTestable(), findsOneWidget);
      await tester.tap(retry);
      await tester.pumpAndSettle();
      expect(find.text('本机安装版本：未读取；构建号：未读取。'), findsOneWidget);
      final dismiss = find.widgetWithText(TextButton, '收起本机安装版本');
      await tester.ensureVisible(dismiss);
      await tester.tap(dismiss);
      await tester.pumpAndSettle();
      expect(retry, findsNothing);
      expect(tester.widget<OutlinedButton>(read).focusNode!.hasFocus, isTrue);
      expect(calls.map((call) => call.method), List.filled(3, 'app.readInstalledVersion'));
      expect(calls.every((call) => call.arguments == null), isTrue);
      expect(version, findsNothing);
      expect(find.textContaining('可长按复制此行'), findsNothing);
      expect(writes, isEmpty);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'local Android version copy is explicit and ignores a receipt from before reread',
    (tester) async {
      const bridge = MethodChannel('qfremote/bridge');
      final messenger = tester.binding.defaultBinaryMessenger;
      final writes = <Object?>[];
      final firstReceipt = Completer<Object?>();
      final secondReceipt = Completer<Object?>();
      var reads = 0;
      messenger.setMockMethodCallHandler(bridge, (call) async {
        expect(call.method, 'app.readInstalledVersion');
        expect(call.arguments, isNull);
        reads++;
        return {'versionName': '3.8.$reads', 'versionCode': 38010 + reads};
      });
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method != 'Clipboard.setData') return null;
        writes.add(call.arguments);
        if (writes.length == 1) return await firstReceipt.future;
        if (writes.length == 2) return await secondReceipt.future;
        return null;
      });
      addTearDown(() {
        if (!firstReceipt.isCompleted) firstReceipt.complete();
        if (!secondReceipt.isCompleted) secondReceipt.complete();
        messenger.setMockMethodCallHandler(bridge, null);
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
      });
      product.main();
      await tester.pumpAndSettle();
      final read = find.widgetWithText(OutlinedButton, '查看本机安装版本');
      final copy = find.widgetWithText(TextButton, '复制本机版本');
      expect(copy, findsNothing);
      await tester.ensureVisible(read);
      await tester.tap(read);
      await tester.pumpAndSettle();
      expect(writes, isEmpty);
      await tester.ensureVisible(copy);
      await tester.tap(copy);
      await tester.pump();
      expect(writes, [
        {'text': '本机安装版本：3.8.1；构建号：38011。'},
      ]);
      expect(tester.widget<TextButton>(copy).onPressed, isNull);
      final close = find.widgetWithText(TextButton, '收起本机安装版本');
      await tester.ensureVisible(close);
      await tester.tap(close);
      await tester.pumpAndSettle();
      expect(copy, findsNothing);
      expect(find.textContaining('本机安装版本：'), findsNothing);
      expect(reads, 1);
      expect(writes, hasLength(1));
      expect(tester.widget<OutlinedButton>(read).focusNode?.hasFocus, true);
      await tester.ensureVisible(read);
      await tester.tap(read);
      await tester.pumpAndSettle();
      expect(tester.widget<TextButton>(copy).onPressed, isNull);
      firstReceipt.complete();
      await tester.pumpAndSettle();
      expect(find.text('已复制本机版本。'), findsNothing);
      await tester.ensureVisible(copy);
      await tester.tap(copy);
      await tester.pump();
      await tester.pump(const Duration(seconds: 6));
      expect(find.textContaining('未收到复制确认'), findsOneWidget);
      expect(tester.widget<TextButton>(copy).onPressed, isNull);
      secondReceipt.completeError(PlatformException(code: 'clipboard-denied'));
      await tester.pumpAndSettle();
      expect(find.textContaining('未收到复制确认'), findsNothing);
      expect(find.text('无法复制，可手动选择上方版本。'), findsOneWidget);
      expect(tester.widget<TextButton>(copy).onPressed, isNotNull);
      await tester.ensureVisible(copy);
      await tester.tap(copy);
      await tester.pumpAndSettle();
      expect(find.text('已复制本机版本。'), findsOneWidget);
      expect(writes.last, {'text': '本机安装版本：3.8.2；构建号：38012。'});
      expect(writes, hasLength(3));
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  for (final opened in [false, true]) {
    testWidgets(
      'unavailable page offers help without opening on launch (browser=$opened)',
      (tester) async {
        tester.view.physicalSize = const Size(320, 480);
        tester.view.devicePixelRatio = 1;
        tester.platformDispatcher.textScaleFactorTestValue = 2;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        const bridge = MethodChannel('qfremote/bridge');
        final calls = <MethodCall>[];
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(bridge, (
          call,
        ) async {
          calls.add(call);
          return opened;
        });
        addTearDown(
          () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
            bridge,
            null,
          ),
        );
        product.main();
        await tester.pumpAndSettle();
        expect(calls, isEmpty);
        expect(find.text('提交反馈'), findsNothing);
        final guide = find.text('查看官方反馈说明');
        expect(guide, findsOneWidget);
        expect(find.textContaining('官网反馈表单暂未开放'), findsOneWidget);
        await tester.ensureVisible(guide);
        await tester.tap(guide);
        await tester.pumpAndSettle();
        expect(calls.map((c) => c.method), ['support.openFeedback']);
        expect(calls.single.arguments, isNull);
        expect(find.text('远程连接尚未开放'), findsOneWidget);
        expect(
          find.textContaining('可手动打开 qfremote.top'),
          opened ? findsNothing : findsOneWidget,
        );
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
  testWidgets(
    'repeated help taps wait for the browser result and retry after failure',
    (tester) async {
      const bridge = MethodChannel('qfremote/bridge');
      final pending = <Completer<bool>>[];
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(bridge, (call) {
        expect(call.method, 'support.openFeedback');
        final result = Completer<bool>();
        pending.add(result);
        return result.future;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(bridge, null));
      product.main();
      await tester.pumpAndSettle();
      final guide = find.text('查看官方反馈说明');
      await tester.tap(guide);
      await tester.pump();
      await tester.tap(guide);
      await tester.pump();
      final callsWhilePending = pending.length;
      for (final result in pending) {
        result.complete(false);
      }
      await tester.pumpAndSettle();
      expect(callsWhilePending, 1);
      expect(find.textContaining('可手动打开 qfremote.top'), findsOneWidget);
      await tester.tap(guide);
      await tester.pump();
      expect(pending.length, 2);
      expect(find.text('https://qfremote.top/help/#contact'), findsOneWidget);
      pending.last.complete(true);
      await tester.pumpAndSettle();
      expect(find.textContaining('可手动打开 qfremote.top'), findsNothing);
      expect(find.text('https://qfremote.top/help/#contact'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'manual address and copy stay usable independently of browser receipts',
    (tester) async {
      const support = MethodChannel('qfremote/bridge');
      final messenger = tester.binding.defaultBinaryMessenger;
      final launches = <Completer<bool>>[];
      final clipboard = Completer<void>();
      var writes = 0;
      messenger.setMockMethodCallHandler(support, (call) {
        expect(call.method, 'support.openFeedback');
        final result = Completer<bool>();
        launches.add(result);
        return result.future;
      });
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          writes++;
          await clipboard.future;
        }
        return null;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(support, null);
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
      });
      product.main();
      await tester.pumpAndSettle();
      final guide = find.text('查看官方反馈说明');
      await tester.tap(guide);
      await tester.pump();
      expect(launches.length, 1);
      final manual = find.text('手动查看帮助地址');
      await tester.ensureVisible(manual);
      await tester.tap(manual);
      await tester.pump();
      expect(writes, 0);
      final address = find.text('https://qfremote.top/help/#contact');
      expect(address, findsOneWidget);
      final copy = find.text('复制帮助地址');
      await tester.ensureVisible(copy);
      await tester.tap(copy);
      await tester.pump();
      expect(writes, 1);
      launches.first.complete(false);
      await tester.pump();
      await tester.ensureVisible(guide);
      await tester.tap(guide);
      await tester.pump();
      expect(launches.length, 2);
      await tester.ensureVisible(copy);
      final copyButton = find.ancestor(
        of: copy,
        matching: find.byType(TextButton),
      );
      expect(tester.widget<TextButton>(copyButton).onPressed, isNull);
      clipboard.complete();
      await tester.pump();
      expect(find.text('已复制帮助地址。'), findsOneWidget);
      launches.last.complete(true);
      await tester.pumpAndSettle();
      expect(address, findsOneWidget);
      expect(find.text('已复制帮助地址。'), findsOneWidget);
      expect(writes, 1);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
  for (final clipboardAllowed in [false, true]) {
    testWidgets(
      'help address survives browser rejection, clipboard=$clipboardAllowed',
      (tester) async {
        tester.view.physicalSize = const Size(320, 400);
        tester.view.devicePixelRatio = 1;
        tester.platformDispatcher.textScaleFactorTestValue = 2;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        const support = MethodChannel('qfremote/bridge');
        final messenger = tester.binding.defaultBinaryMessenger;
        final writes = <Object?>[];
        messenger.setMockMethodCallHandler(support, (_) async => false);
        messenger.setMockMethodCallHandler(SystemChannels.platform, (
          call,
        ) async {
          if (call.method == 'Clipboard.setData') {
            writes.add(call.arguments);
            if (!clipboardAllowed) throw PlatformException(code: 'unavailable');
          }
          return null;
        });
        addTearDown(() {
          messenger.setMockMethodCallHandler(support, null);
          messenger.setMockMethodCallHandler(SystemChannels.platform, null);
        });
        product.main();
        await tester.pumpAndSettle();
        const url = 'https://qfremote.top/help/#contact';
        expect(find.text(url), findsNothing);
        final guide = find.text('查看官方反馈说明');
        await tester.ensureVisible(guide);
        await tester.tap(guide);
        await tester.pumpAndSettle();
        expect(find.text(url), findsOneWidget);
        expect(writes, isEmpty);
        final copy = find.text('复制帮助地址');
        await tester.ensureVisible(copy);
        await tester.tap(copy);
        await tester.pumpAndSettle();
        expect(writes, [
          <String, dynamic>{'text': url},
        ]);
        expect(find.text(url), findsOneWidget);
        expect(
          find.textContaining(clipboardAllowed ? '已复制帮助地址' : '无法复制，可手动输入'),
          findsOneWidget,
        );
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      },
    );
  }
  testWidgets(
    'narrow help recovery offers selectable text and announces a pending copy',
    (tester) async {
      tester.view.physicalSize = const Size(320, 400);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      const support = MethodChannel('qfremote/bridge');
      final clipboard = Completer<void>();
      final messenger = tester.binding.defaultBinaryMessenger;
      final writes = <Object?>[];
      messenger.setMockMethodCallHandler(support, (_) async => false);
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          writes.add(call.arguments);
          await clipboard.future;
        }
        return null;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(support, null);
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
      });
      product.main();
      await tester.pumpAndSettle();
      final help = find.text('查看官方反馈说明');
      await tester.ensureVisible(help);
      await tester.tap(help);
      await tester.pumpAndSettle();
      const url = 'https://qfremote.top/help/#contact';
      final address = find.byWidgetPredicate(
        (widget) => widget is SelectableText && widget.data == url,
      );
      final manualExists = address.evaluate().isNotEmpty;
      if (manualExists) {
        await tester.ensureVisible(address);
        await tester.longPress(address);
        await tester.pumpAndSettle();
        final editor = tester.widget<EditableText>(
          find.descendant(of: address, matching: find.byType(EditableText)),
        );
        expect(editor.readOnly, true);
        expect(editor.controller.selection.isCollapsed, false);
        expect(tester.takeException(), isNull);
        await tester.tapAt(const Offset(4, 4));
        await tester.pumpAndSettle();
      }
      final copy = find.text('复制帮助地址');
      await tester.ensureVisible(copy);
      await tester.tap(copy);
      await tester.pump();
      final status = find.ancestor(
        of: find.text('正在等待系统确认复制，可手动选择上方地址。'),
        matching: find.byWidgetPredicate(
          (widget) =>
              widget is Semantics && widget.properties.liveRegion == true,
        ),
      );
      final announcesPending = status.evaluate().isNotEmpty;
      clipboard.complete();
      await tester.pumpAndSettle();
      expect(
        manualExists,
        true,
        reason: 'browser failure leaves a non-selectable address',
      );
      expect(
        announcesPending,
        true,
        reason: 'copy has no live progress while awaiting the system',
      );
      expect(writes, [
        <String, dynamic>{'text': url},
      ]);
      expect(find.text('已复制帮助地址。'), findsOneWidget);
      expect(address, findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('manual official help works after a browser launch receipt', (
    tester,
  ) async {
    const url = 'https://qfremote.top/help/#contact';
    const support = MethodChannel('qfremote/bridge');
    final messenger = tester.binding.defaultBinaryMessenger;
    var launches = 0;
    final writes = <Object?>[];
    messenger.setMockMethodCallHandler(support, (call) async {
      expect(call.method, 'support.openFeedback');
      launches++;
      return true;
    });
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') writes.add(call.arguments);
      return null;
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(support, null);
      messenger.setMockMethodCallHandler(SystemChannels.platform, null);
    });
    product.main();
    await tester.pumpAndSettle();
    final launch = find.text('查看官方反馈说明');
    final reveal = find.text('手动查看帮助地址');
    await tester.ensureVisible(launch);
    await tester.tap(launch);
    await tester.pumpAndSettle();
    expect(find.text(url), findsNothing);
    await tester.ensureVisible(reveal);
    await tester.tap(reveal);
    await tester.pumpAndSettle();
    expect(launches, 1);
    expect(writes, isEmpty);
    expect(find.byWidgetPredicate(
      (widget) => widget is SelectableText && widget.data == url,
    ), findsOneWidget);

    final copy = find.text('复制帮助地址');
    await tester.ensureVisible(copy);
    await tester.tap(copy);
    await tester.pumpAndSettle();
    expect(writes, [<String, dynamic>{'text': url}]);
    await tester.ensureVisible(launch);
    await tester.tap(launch);
    await tester.pumpAndSettle();
    expect(launches, 2);
    expect(find.text(url), findsOneWidget);
    expect(writes, hasLength(1));
    final close = find.text('收起帮助地址');
    await tester.ensureVisible(close);
    await tester.tap(close);
    await tester.pumpAndSettle();
    expect(find.text(url), findsNothing);
    await tester.ensureVisible(reveal);
    await tester.tap(reveal);
    await tester.pumpAndSettle();
    expect(find.text(url), findsOneWidget);
    expect(find.text('已复制帮助地址。'), findsNothing);
    expect(launches, 2);
    expect(writes, hasLength(1));
    const checklist = 'https://qfremote.top/help/#feedback-privacy-checklist';
    expect(find.byWidgetPredicate(
      (widget) => widget is SelectableText && widget.data == checklist,
    ), findsOneWidget);
    final copyChecklist = find.text('复制反馈脱敏清单地址');
    await tester.ensureVisible(copyChecklist);
    await tester.tap(copyChecklist);
    await tester.pumpAndSettle();
    expect(writes, [
      <String, dynamic>{'text': url},
      <String, dynamic>{'text': checklist},
    ]);
    expect(find.text('已复制官方地址。'), findsOneWidget);
    final footerClose = find.text('收起此处帮助地址');
    await tester.ensureVisible(footerClose);
    await tester.tap(footerClose);
    await tester.pumpAndSettle();
    expect(find.text(checklist), findsNothing);
    final heading = tester.widget<TextButton>(
      find.widgetWithText(TextButton, '手动查看帮助地址'),
    );
    expect(heading.focusNode?.hasFocus, isTrue);
    expect(reveal.hitTestable(), findsOneWidget);
    await tester.ensureVisible(reveal);
    await tester.tap(reveal);
    await tester.pumpAndSettle();
    expect(find.text(checklist), findsOneWidget);
    expect(find.text('已复制官方地址。'), findsNothing);
    expect(launches, 2);
    expect(writes, hasLength(2));
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('lost browser receipt exposes help without a duplicate launch', (
    tester,
  ) async {
    const method = MethodChannel('qfremote/bridge');
    final messenger = tester.binding.defaultBinaryMessenger;
    final unresolved = Completer<bool>();
    int launches = 0;
    messenger.setMockMethodCallHandler(method, (_) {
      launches++;
      return launches == 1 ? unresolved.future : Future.value(true);
    });
    addTearDown(() => messenger.setMockMethodCallHandler(method, null));
    product.main();
    await tester.pumpAndSettle();
    final guide = find.text('查看官方反馈说明');
    await tester.tap(guide);
    await tester.pump();
    expect(find.text('正在打开浏览器…'), findsOneWidget);
    await tester.pump(const Duration(seconds: 6));
    final hasFallback = find
        .text('https://qfremote.top/help/#contact')
        .evaluate()
        .isNotEmpty;
    final openAction = find.ancestor(of: guide, matching: find.byType(TextButton));
    expect(tester.widget<TextButton>(openAction).onPressed, isNull);
    expect(launches, 1);
    final close = find.text('收起帮助地址');
    await tester.ensureVisible(close);
    await tester.tap(close);
    await tester.pump();
    expect(find.text('https://qfremote.top/help/#contact'), findsNothing);
    unresolved.complete(false);
    await tester.pumpAndSettle();
    expect(
      hasFallback,
      true,
      reason: 'missing fallback after browser receipt timeout',
    );
    expect(find.textContaining('未收到浏览器打开确认'), findsOneWidget);
    expect(launches, 1);
    expect(find.text('https://qfremote.top/help/#contact'), findsNothing);
    final reveal = find.text('手动查看帮助地址');
    await tester.ensureVisible(reveal);
    await tester.tap(reveal);
    await tester.pump();
    await tester.ensureVisible(guide);
    await tester.tap(guide);
    await tester.pumpAndSettle();
    expect(launches, 2);
    expect(find.text('https://qfremote.top/help/#contact'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'closing an Android account help topic discards its clipboard receipt only',
    (tester) async {
      final messenger = tester.binding.defaultBinaryMessenger;
      final receipt = Completer<void>();
      final writes = <Object?>[];
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          writes.add(call.arguments);
          if (writes.length == 1) await receipt.future;
        }
        return null;
      });
      addTearDown(() {
        if (!receipt.isCompleted) receipt.complete();
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
      });
      product.main();
      await tester.pumpAndSettle();
      final heading = find.text('账号恢复说明');
      final copy = find.widgetWithText(TextButton, '复制账号恢复说明地址');
      Future<void> toggle() async {
        await tester.ensureVisible(heading);
        await tester.tap(heading);
        await tester.pumpAndSettle();
      }
      await toggle();
      await tester.ensureVisible(copy);
      await tester.tap(copy);
      await tester.pump();
      expect(writes, [
        {'text': 'https://qfremote.top/help/#account-recovery'},
      ]);
      await toggle();
      await toggle();
      expect(find.textContaining('正在等待系统确认复制'), findsNothing);
      expect(tester.widget<TextButton>(copy).onPressed, isNull);
      receipt.complete();
      await tester.pumpAndSettle();
      expect(find.text('已复制官方地址。'), findsNothing);
      await tester.ensureVisible(copy);
      await tester.tap(copy);
      await tester.pumpAndSettle();
      expect(writes, hasLength(2));
      expect(find.text('已复制官方地址。'), findsOneWidget);
      await toggle();
      await toggle();
      expect(find.text('已复制官方地址。'), findsNothing);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'slow clipboard receipt keeps selection available and permits retry only after settlement',
    (tester) async {
      const support = MethodChannel('qfremote/bridge');
      final messenger = tester.binding.defaultBinaryMessenger;
      final unresolved = Completer<void>();
      int writes = 0;
      messenger.setMockMethodCallHandler(support, (_) async => false);
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          writes++;
          if (writes == 1) await unresolved.future;
        }
        return null;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(support, null);
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
      });
      product.main();
      await tester.pumpAndSettle();
      await tester.tap(find.text('查看官方反馈说明'));
      await tester.pumpAndSettle();
      final copy = find.text('复制帮助地址');
      await tester.ensureVisible(copy);
      await tester.tap(copy);
      await tester.pump();
      await tester.pump(const Duration(seconds: 6));
      final timedOut = find.textContaining('未收到复制确认').evaluate().isNotEmpty;
      final helpAction = find.ancestor(of: copy, matching: find.byType(TextButton));
      expect(tester.widget<TextButton>(helpAction).onPressed, isNull);
      await tester.ensureVisible(find.text('账户注销说明'));
      await tester.tap(find.text('账户注销说明'));
      await tester.pumpAndSettle();
      final otherCopy = find.text('复制账户注销说明地址');
      final otherAction = find.ancestor(of: otherCopy, matching: find.byType(TextButton));
      expect(tester.widget<TextButton>(otherAction).onPressed, isNull);
      expect(
        find.byWidgetPredicate((widget) => widget is SelectableText &&
            widget.data == 'https://qfremote.top/help/#account-closure'),
        findsOneWidget,
      );
      expect(writes, 1);
      unresolved.complete();
      await tester.pumpAndSettle();
      expect(
        timedOut,
        true,
        reason: 'missing guidance after clipboard receipt timeout',
      );
      expect(find.textContaining('未收到复制确认'), findsNothing);
      expect(find.text('已复制帮助地址。'), findsOneWidget);
      expect(writes, 1);
      await tester.ensureVisible(copy);
      await tester.tap(copy);
      await tester.pumpAndSettle();
      expect(writes, 2);
      expect(find.text('已复制帮助地址。'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
