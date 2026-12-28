import 'dart:async';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/services.dart';
import 'package:qfremote/data/repositories/device_repository.dart';
import 'package:qfremote/data/services/api_client.dart';
import 'package:qfremote/data/services/device_list_fetcher.dart';
import 'package:qfremote/ui/features/devices/device_list_screen.dart';
import 'package:qfremote/ui/theme.dart';

class _Stats extends QfApiClient {
  _Stats() : super(baseUrl: 'https://example.invalid');
  List<Object?> rows = [];
  int resolves = 0;
  Completer<void>? hold;
  Object? failure;
  @override
  Future<Map<String, Object?>> getJson(
    String path, {
    Map<String, String>? headers,
    Duration timeout = const Duration(seconds: 10),
  }) async {
    if (path == '/home/api/stats') {
      await hold?.future;
      if (failure != null) throw failure!;
      return {'ok': true, 'user': 'owner', 'devices': rows};
    }
    resolves++;
    return {
      'ok': false,
      'code': 'AMBIGUOUS',
      'candidates': [
        {'nodeid': 'beta', 'online': true},
        {'nodeid': 'alpha', 'online': true},
      ],
    };
  }
}

Map<String, Object?> _row(String id, String os, {bool stale = false}) => {
  'name': '工作电脑',
  'nodeid': id,
  'online': true,
  'stale': stale,
  'os': os,
};

void main() {
  driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
  late _Stats api;
  late DeviceListFetcher fetcher;
  setUp(() {
    api = _Stats();
    fetcher = DeviceListFetcher(
      apiClient: api,
      cookieProvider: () async => null,
      expectedOwner: 'owner',
    );
  });
  tearDown(() => api.dispose());

  test('同名同状态的设备按 stats 原行标识归属，不按 resolve 先后猜配', () async {
    api.rows = [_row('alpha', 'Win'), _row('beta', 'Linux')];
    final rows = await fetcher.fetchDevices() as DeviceInventory;
    expect(
      {for (final d in rows) d.nodeId: d.os},
      {'alpha': 'Win', 'beta': 'Linux'},
    );
    expect(rows.complete, isTrue);
    expect(api.resolves, 0);
  });

  test('混合回包中冲突、坏标识、缺标识不得借用同名候选；不做全量删除', () async {
    api.rows = [
      _row('alpha', 'Win'),
      _row('alpha', 'Linux'),
      _row('beta', 'Win'),
      _row(' node ', 'Win'),
      _row('bad/path', 'Linux'),
      _row('other', 'Linux')..remove('nodeid'),
    ];
    final rows = await fetcher.fetchDevices() as DeviceInventory;
    expect(rows.map((d) => d.nodeId), ['beta']);
    expect(rows.complete, isFalse);
    expect(api.resolves, 0);
  });

  test('旧版同名同在线状态不猜配，过期行和离线行不能打开', () async {
    final services = Services.memory();
    final vm = services.deviceListViewModel(fetcher: fetcher);
    try {
      api.rows = [
        _row('alpha', 'Win')..remove('nodeid'),
        _row('beta', 'Linux')..remove('nodeid'),
      ];
      await vm.refresh();
      expect(vm.incomplete, isTrue);
      expect(vm.devices, isEmpty);
      expect(api.resolves, 1);
      api.rows = [
        _row('alpha', 'Win')..remove('stale'),
        _row('beta', 'Linux')..['online'] = false,
      ];
      await vm.refresh();
      expect(vm.devices, hasLength(2));
      expect(vm.offlineDevices.single.nodeId, 'beta');
      expect(vm.onlineDevices, isEmpty);
      expect(vm.devices.any(vm.canOpen), isFalse);
    } finally {
      vm.dispose();
      await services.dispose();
    }
  });

  for (final dark in [true, false]) {
    testWidgets('窄屏大字同名行分辨、旧行与过期行不可点、整轮成功可恢复 dark=$dark', (t) async {
      t.view.physicalSize = const Size(280, 760);
      t.view.devicePixelRatio = 1;
      t.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(t.view.reset);
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      final services = Services.memory();
      await services.deviceRepository.refreshFromServer([
        const DeviceInfo(nodeId: 'old', name: '上次设备', online: true),
      ]);
      final vm = services.deviceListViewModel(fetcher: fetcher);
      final tapped = <String>[];
      try {
        await t.pumpWidget(
          MaterialApp(
            theme: dark ? QfTheme.dark() : QfTheme.light(),
            home: Scaffold(
              body: DeviceListScreen(
                viewModel: vm,
                onOpenDevice: (d) => tapped.add(d.nodeId),
              ),
            ),
          ),
        );
        await t.pumpAndSettle();
        expect(find.text('待核实'), findsOneWidget);
        expect(find.textContaining('请下拉刷新'), findsOneWidget);
        await t.tap(find.text('上次设备'));
        expect(tapped, isEmpty);
        api.rows = [
          _row('alpha', 'Win'),
          _row('beta', 'Win', stale: true),
          null,
        ];
        await t.drag(find.byType(CustomScrollView), const Offset(0, 400));
        await t.pumpAndSettle();
        expect(vm.incomplete, isTrue);
        expect(vm.devices, hasLength(3));
        expect(vm.onlineDevices.map((d) => d.nodeId), ['alpha']);
        for (final id in ['beta', 'alpha']) {
          final label = find.text('标识：$id');
          await t.scrollUntilVisible(
            label,
            100,
            scrollable: find.byType(Scrollable).first,
          );
          await t.ensureVisible(label);
          await t.pumpAndSettle();
          final tile = find.ancestor(
            of: label,
            matching: find.byType(ListTile),
          );
          final pill = find.descendant(
            of: tile,
            matching: find.text(id == 'alpha' ? '在线' : '待核实'),
          );
          expect(pill, findsOneWidget);
          expect(
            t.getTopLeft(pill).dy,
            greaterThanOrEqualTo(t.getBottomLeft(label).dy),
          );
          expect(t.getSize(label).width, greaterThanOrEqualTo(210));
          await t.tap(label);
          await t.pumpAndSettle();
        }
        expect(tapped, ['alpha']);
        final prior = t
            .widget<ListTile>(
              find.ancestor(
                of: find.text('标识：alpha'),
                matching: find.byType(ListTile),
              ),
            )
            .onTap!;
        api.rows = [_row('beta', 'Win')];
        api.hold = Completer<void>();
        final refresh = vm.refresh();
        prior();
        expect(tapped, ['alpha']);
        api.hold!.complete();
        await refresh;
        await t.pumpAndSettle();
        expect(find.text('上次设备'), findsNothing);
        expect(find.text('待核实'), findsNothing);
        expect(find.text('工作电脑'), findsOneWidget);
        prior();
        expect(tapped, ['alpha']);
        await t.tap(find.text('工作电脑'));
        expect(tapped, ['alpha', 'beta']);
        expect(t.takeException(), isNull);
      } finally {
        await t.pumpWidget(const SizedBox.shrink());
        vm.dispose();
        await services.dispose();
      }
    });
  }

  testWidgets('设备刷新失败不显示框架异常和原始回包，手动重试可恢复', (t) async {
    final services = Services.memory();
    final vm = services.deviceListViewModel(fetcher: fetcher);
    try {
      api.failure = const FormatException('内部回包内容');
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(body: DeviceListScreen(viewModel: vm)),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.text('立即同步'));
      await t.pumpAndSettle();
      expect(find.textContaining('内部回包内容'), findsNothing);
      expect(find.textContaining('设备列表响应异常'), findsOneWidget);
      api.failure = null;
      api.rows = [_row('alpha', 'Win')];
      await t.tap(find.text('重试'));
      await t.pumpAndSettle();
      expect(find.text('工作电脑'), findsOneWidget);
    } finally {
      await t.pumpWidget(const SizedBox.shrink());
      vm.dispose();
      await services.dispose();
    }
  });
}
