import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/manifest.dart';
import 'package:qfremote/core/update_policy.dart';
import 'package:qfremote/ui/about.dart';
import 'package:qfremote/ui/force_update.dart';
import 'package:qfremote/ui/theme.dart';

final _palette = QfPalette(QfThemeMode.dark, catalogId: 'pro-black-gold');

ReleaseEntry _entry([String hash = 'a']) => ReleaseEntry(
  version: '3.0.1',
  url: 'https://app.qfremote.top/dl/update.apk',
  sha256: hash * 64,
  size: 1000,
  notes: '更新说明 $hash',
);

typedef _Report = void Function(int, int?, int?);

class _Updater {
  final downloads = <Completer<File>>[];
  final progress = <_Report>[];
  final opened = <File>[];
  final openedGate = Completer<void>();
  int skipped = 0;

  Future<File> download(ReleaseEntry entry, _Report report) {
    progress.add(report);
    final gate = Completer<File>();
    downloads.add(gate);
    return gate.future;
  }

  Future<void> open(File file) {
    opened.add(file);
    return openedGate.future;
  }

  Widget force(ReleaseEntry entry) => MaterialApp(
    theme: QfTheme.dark(),
    home: Scaffold(
      body: ForceUpdateView(
        palette: _palette,
        currentVersion: '3.0.0',
        entry: entry,
        download: download,
        openInstaller: open,
        onSkipOnce: () => skipped++,
      ),
    ),
  );

  Future<void> about(
    WidgetTester t,
    Future<AboutUpdateResult> Function() check, {
    double scale = 1,
  }) async {
    final deps = AboutDeps(
      currentVersion: '3.0.0',
      palette: _palette,
      probeNow: () => throw StateError('unexpected probe'),
      checkUpdate: () async => null,
      checkUpdateDetail: check,
      download: download,
      openInstaller: open,
      diagnosticsText: () async => '',
    );
    await t.pumpWidget(
      MaterialApp(
        theme: QfTheme.dark(),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: TextScaler.linear(scale)),
          child: child!,
        ),
        home: Scaffold(
          body: Builder(
            builder: (ctx) => TextButton(
              onPressed: () => showQfAboutDialog(ctx, deps),
              child: const Text('关于入口'),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.text('关于入口'));
    await t.pumpAndSettle();
    await press(t, '检查更新');
    await t.pumpAndSettle();
  }
}

Future<void> press(WidgetTester t, String label) async {
  await t.ensureVisible(find.text(label));
  await t.pump();
  await t.tap(find.text(label));
  await t.pump();
}

void main() {
  const skip = '下载失败？先进入软件，下次再更新';
  for (final oldSucceeds in [true, false]) {
    testWidgets('强更 15 秒超时重试：旧进度、旧结果($oldSucceeds)均不覆盖本轮', (t) async {
      final u = _Updater();
      await t.pumpWidget(u.force(_entry()));
      await press(t, '立即更新');
      await t.pump(const Duration(seconds: 15));
      expect(find.text(skip), findsOneWidget);
      await press(t, '重新下载更新');
      u.progress[1](200, 1000, 20);
      u.progress[0](900, 1000, 90);
      await t.pump();
      expect(find.text('正在下载… 20%'), findsOneWidget);
      if (oldSucceeds) {
        u.downloads[0].complete(File('/tmp/old.apk'));
      } else {
        u.downloads[0].completeError(const HttpException('下载失败：HTTP 500'));
      }
      await t.pump();
      expect(find.text(skip), findsNothing);
      expect(find.text('打开安装包'), findsNothing);
      expect(find.text('正在下载… 20%'), findsOneWidget);
      await t.pump(const Duration(seconds: 8));
      expect(find.textContaining('8 秒无下载进展'), findsOneWidget);
      final correct = File('/tmp/current.apk');
      u.downloads[1].complete(correct);
      await t.pumpAndSettle();
      await press(t, '打开安装包');
      expect(u.opened, [correct]);
      expect(u.skipped, 0);
      u.openedGate.complete();
      await t.pump();
    });
  }

  testWidgets('强更重试被下载服务互斥拒绝：迟到的前轮核对成功不能恢复安装按钮', (t) async {
    final u = _Updater();
    await t.pumpWidget(u.force(_entry()));
    await press(t, '立即更新');
    await t.pump(const Duration(seconds: 15));
    await press(t, '重新下载更新');
    u.downloads[1].completeError(const FormatException('已有更新下载正在进行。'));
    await t.pumpAndSettle();
    expect(find.textContaining('已有更新下载正在进行。'), findsOneWidget);
    u.downloads[0].complete(File('/tmp/old.apk'));
    await t.pumpAndSettle();
    expect(find.text('打开安装包'), findsNothing);
    expect(find.text('下载完成，完整性核对通过'), findsNothing);
    expect(find.text('重新下载更新'), findsOneWidget);
    expect(u.opened, isEmpty);
  });

  testWidgets('强更重试中，前次迟到失败不得取消本轮计时或出现放行出口', (t) async {
    final u = _Updater();
    await t.pumpWidget(u.force(_entry()));
    await press(t, '立即更新');
    await t.pump(const Duration(seconds: 15));
    await press(t, '重新下载更新');
    u.downloads.first.completeError(const HttpException('下载失败：HTTP 500'));
    await t.pump();
    expect(find.text(skip), findsNothing);
    expect(find.text('下载中…'), findsOneWidget);
    await t.pump(const Duration(seconds: 15));
    expect(find.textContaining('下载超时'), findsOneWidget);
    expect(find.text(skip), findsOneWidget);
  });

  testWidgets('强更换同版不同散列：旧成功与旧计时器不再生效', (t) async {
    final u = _Updater();
    await t.pumpWidget(u.force(_entry()));
    await press(t, '立即更新');
    await t.pumpWidget(u.force(_entry('b')));
    u.downloads.single.complete(File('/tmp/old.apk'));
    await t.pump(const Duration(seconds: 16));
    expect(find.text('打开安装包'), findsNothing);
    expect(find.text(skip), findsNothing);
    await press(t, '立即更新');
    expect(u.downloads, hasLength(2));
    u.downloads.last.complete(File('/tmp/new.apk'));
    await t.pumpAndSettle();
    await t.pumpWidget(u.force(_entry('c')));
    expect(find.text('打开安装包'), findsNothing);
    expect(find.text('立即更新'), findsOneWidget);
  });

  testWidgets('强更：重复回调和倒退字节数不延后无进展提示', (t) async {
    final u = _Updater();
    await t.pumpWidget(u.force(_entry()));
    await press(t, '立即更新');
    u.progress.single(500, 1000, 50);
    await t.pump(const Duration(seconds: 7));
    u.progress.single(490, 1000, 49);
    u.progress.single(500, 1000, 50);
    await t.pump(const Duration(seconds: 1));
    expect(find.textContaining('8 秒无下载进展'), findsOneWidget);
    u.downloads.single.complete(File('/tmp/new.apk'));
    await t.pumpAndSettle();
  });

  for (final mode in ['failed', 'new', 'same', 'latest']) {
    testWidgets('关于复查 $mode：核对中收起旧包，只有同一产物可再次打开', (t) async {
      final u = _Updater();
      var checks = 0;
      final second = Completer<AboutUpdateResult>();
      await u.about(
        t,
        () async => ++checks == 1
            ? AboutUpdateResult.available(_entry())
            : second.future,
      );
      await press(t, '下载更新');
      final original = File('/tmp/verified.apk');
      u.downloads.single.complete(original);
      await t.pumpAndSettle();
      expect(find.text('打开安装包'), findsOneWidget);
      await press(t, '检查更新');
      expect(find.text('打开安装包'), findsNothing);
      expect(find.text('更新说明 a'), findsNothing);
      expect(find.text('下载完成，完整性核对通过'), findsNothing);
      second.complete(switch (mode) {
        'failed' => AboutUpdateResult.failed(),
        'new' => AboutUpdateResult.available(_entry('b')),
        'same' => AboutUpdateResult.available(_entry()),
        _ => AboutUpdateResult.upToDate(),
      });
      await t.pumpAndSettle();
      expect(
        find.text('打开安装包'),
        mode == 'same' ? findsOneWidget : findsNothing,
      );
      expect(find.text('下载更新'), mode == 'new' ? findsOneWidget : findsNothing);
      if (mode == 'same') {
        await press(t, '打开安装包');
        expect(u.opened, [original]);
        u.openedGate.complete();
        await t.pump();
      }
    });
  }

  testWidgets('关于检查抛错可重试，下载与查新互斥，迟到进度不串轮', (t) async {
    final u = _Updater();
    var calls = 0;
    await u.about(t, () async {
      if (++calls == 1) throw StateError('private path');
      return AboutUpdateResult.available(_entry());
    });
    expect(t.takeException(), isNull);
    expect(find.textContaining('private path'), findsNothing);
    expect(find.text('已经是最新版'), findsNothing);
    await press(t, '检查更新');
    await t.pumpAndSettle();
    await press(t, '下载更新');
    await press(t, '检查更新');
    expect(calls, 2);
    u.downloads.single.completeError(
      const FileSystemException('storage', '/private/path'),
    );
    await t.pumpAndSettle();
    expect(find.textContaining('/private/path'), findsNothing);
    await press(t, '下载更新');
    u.progress[1](100, 1000, 10);
    u.progress[0](900, 1000, 90);
    await t.pump();
    expect(find.text('正在下载… 10%'), findsOneWidget);
    u.downloads.last.complete(File('/tmp/new.apk'));
    await t.pumpAndSettle();
  });

  for (final force in [true, false]) {
    testWidgets('更新入口 force=$force：收满字节不宣告完成，打开失败可重试且不解锁', (t) async {
      final u = _Updater();
      if (force) {
        await t.pumpWidget(u.force(_entry()));
        await press(t, '立即更新');
      } else {
        await u.about(t, () async => AboutUpdateResult.available(_entry()));
        await press(t, '下载更新');
      }
      u.progress.single(100, 100, 100);
      await t.pump();
      expect(find.text('正在下载… 100%'), findsNothing);
      expect(find.text('打开安装包'), findsNothing);
      u.progress.single(1000, 1000, 100);
      await t.pump();
      expect(find.textContaining('等待完整性核对'), findsOneWidget);
      expect(find.text('下载完成，完整性核对通过'), findsNothing);
      expect(find.text('打开安装包'), findsNothing);
      final verified = File('/tmp/verified.apk');
      u.downloads.single.complete(verified);
      await t.pumpAndSettle();
      await press(t, '打开安装包');
      expect(u.opened, [verified]);
      expect(find.text('正在打开…'), findsOneWidget);
      await press(t, '正在打开…');
      expect(u.opened, [verified]);
      u.openedGate.completeError(StateError('private path'));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(find.textContaining('private path'), findsNothing);
      expect(find.textContaining('未能打开安装包'), findsOneWidget);
      expect(find.text('打开安装包'), findsOneWidget);
      expect(find.text(skip), findsNothing);
      expect(u.skipped, 0);
    });
  }

  testWidgets('关于 280dp × 200%：更新操作上下排列、触达不缩字号', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(280, 460);
    addTearDown(t.view.reset);
    final u = _Updater();
    await u.about(
      t,
      () async => AboutUpdateResult.available(_entry()),
      scale: 2,
    );
    expect(t.takeException(), isNull);
    final check = find.text('检查更新');
    final download = find.text('下载更新');
    expect(MediaQuery.textScalerOf(t.element(check)).scale(10), 20);
    expect(t.getBottomLeft(check).dy, lessThan(t.getTopLeft(download).dy));
    final tap = find.ancestor(
      of: download,
      matching: find.byType(QfButtonTapTarget),
    );
    expect(t.getSize(tap).height, greaterThanOrEqualTo(44));
    await press(t, '下载更新');
    expect(u.downloads, hasLength(1));
    u.downloads.single.complete(File('/tmp/verified.apk'));
    await t.pumpAndSettle();
    await press(t, '打开安装包');
    expect(u.opened, hasLength(1));
    u.openedGate.complete();
    await t.pump();
    expect(t.takeException(), isNull);
  });
}
