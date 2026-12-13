import 'package:drift/drift.dart' hide isNull, isNotNull;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/services.dart';
import 'package:qfremote/data/repositories/device_repository.dart';
import 'package:qfremote/data/services/device_list_fetcher.dart';
import 'package:qfremote/ui/features/devices/device_list_screen.dart';
import 'package:qfremote/ui/features/devices/device_list_view_model.dart';
import 'package:qfremote/ui/theme.dart';

/// 第 2 轮 #2：DeviceListScreen widget 测试。
void main() {
  driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
  Future<DeviceListViewModel> pumpList(
    WidgetTester tester, {
    List<DeviceInfo> seed = const [],
    DeviceListSource? fetcher,
    void Function(DeviceInfo device)? onOpenDevice,
  }) async {
    final services = Services.memory();
    final repo = services.deviceRepository;
    if (seed.isNotEmpty) await repo.refreshFromServer(seed);
    final vm = DeviceListViewModel(repo, fetcher: fetcher);
    await tester.pumpWidget(
      MaterialApp(
        theme: QfTheme.light(),
        home: Scaffold(
          body: DeviceListScreen(viewModel: vm, onOpenDevice: onOpenDevice),
        ),
      ),
    );
    await tester.pump();
    return vm;
  }

  testWidgets('设备行渲染，点行回调 onOpenDevice 带 nodeId', (tester) async {
    DeviceInfo? tapped;
    final vm = await pumpList(
      tester,
      seed: const [
        DeviceInfo(nodeId: 'n1', name: '客厅电脑', online: true),
        DeviceInfo(nodeId: 'n2', name: '笔记本', online: false),
      ],
      onOpenDevice: (d) => tapped = d,
    );
    expect(find.text('客厅电脑'), findsOneWidget);
    expect(find.text('笔记本'), findsOneWidget);
    expect(find.text('在线'), findsOneWidget);
    expect(find.text('离线'), findsOneWidget);
    await tester.tap(find.text('客厅电脑'));
    await tester.pump();
    expect(tapped?.nodeId, 'n1');
    vm.dispose();
    await tester.pumpAndSettle();
  });

  testWidgets('窄宽双倍字号：长设备名与状态纵排且行仍可点', (tester) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    const name = '办公室长名称测试设备一二三四五六七八九十';
    const detail = '测试设备系统版本';
    DeviceInfo? tapped;
    final vm = await pumpList(
      tester,
      seed: const [
        DeviceInfo(nodeId: 'fixture-row', name: name, os: detail, online: true),
      ],
      onOpenDevice: (device) => tapped = device,
    );
    addTearDown(vm.dispose);
    await tester.pumpAndSettle();
    final title = find.text(name);
    final subtitle = find.text(detail);
    final status = find.text('在线');
    expect(MediaQuery.textScalerOf(tester.element(title)).scale(16), 32);
    expect(tester.getRect(subtitle).bottom, lessThanOrEqualTo(tester.getRect(status).top));
    expect(tester.getRect(title).right, lessThanOrEqualTo(320));
    expect(tester.getRect(status).right, lessThanOrEqualTo(320));
    await tester.ensureVisible(status);
    await tester.pumpAndSettle();
    expect(status.hitTestable(), findsOneWidget);
    await tester.tap(status);
    await tester.pump();
    expect(tapped?.nodeId, 'fixture-row');
    expect(tester.takeException(), isNull);
  });

  testWidgets('宽屏标准字号：设备状态仍位于名称右侧', (tester) async {
    tester.view.physicalSize = const Size(800, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final vm = await pumpList(tester, seed: const [
      DeviceInfo(nodeId: 'fixture-wide', name: '测试设备', online: false),
    ]);
    addTearDown(vm.dispose);
    await tester.pumpAndSettle();
    final row = tester.widget<ListTile>(find.byType(ListTile));
    expect(row.trailing, isNotNull);
    expect(find.text('离线'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('空态点“立即同步”触发 refresh', (tester) async {
    var calls = 0;
    final vm = await pumpList(tester, fetcher: _CountingSource(() => calls++));
    expect(find.text('暂无设备'), findsOneWidget);
    await tester.tap(find.text('立即同步'));
    await tester.pump();
    expect(calls, 1);
    vm.dispose();
    await tester.pumpAndSettle();
  });

  testWidgets('F-08：部分解析失败显示未更新提示，完整刷新后消失', (tester) async {
    final source = _InventorySource();
    final vm = await pumpList(
      tester,
      seed: const [DeviceInfo(nodeId: 'n1', name: '客厅电脑', online: true)],
      fetcher: source,
    );
    expect(vm.incomplete, isFalse);
    expect(find.textContaining('未更新'), findsNothing);

    // 部分设备解析失败：VM 暴露 incomplete，UI 明示未更新。
    source.complete = false;
    await vm.refresh();
    await tester.pump();
    expect(vm.incomplete, isTrue);
    expect(find.textContaining('部分设备信息未更新'), findsOneWidget);
    expect(find.text('客厅电脑'), findsOneWidget,
        reason: '未更新提示与现有列表并存，不整页报错');

    // 下一轮完整刷新成功：提示清掉。
    source.complete = true;
    await vm.refresh();
    await tester.pump();
    expect(vm.incomplete, isFalse);
    expect(find.textContaining('未更新'), findsNothing);
    vm.dispose();
    await tester.pumpAndSettle();
  });

  testWidgets('F-08：空列表且部分解析失败也显示未更新提示', (tester) async {
    final source = _InventorySource()
      ..complete = false
      ..rows = const [];
    final vm = await pumpList(tester, fetcher: source);
    await vm.refresh();
    await tester.pump();
    expect(vm.incomplete, isTrue);
    expect(find.textContaining('部分设备信息未更新'), findsOneWidget);
    expect(find.text('暂无设备'), findsOneWidget);
    vm.dispose();
    await tester.pumpAndSettle();
  });

  testWidgets('短屏大字：未更新提示、空态与同步按钮都能滚动到', (tester) async {
    tester.view.physicalSize = const Size(320, 120);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final source = _InventorySource()
      ..complete = false
      ..rows = const [];
    final vm = await pumpList(tester, fetcher: source);
    addTearDown(vm.dispose);
    await vm.refresh();
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.textContaining('部分设备信息未更新'), findsOneWidget);
    final action = find.text('立即同步');
    await tester.ensureVisible(action);
    await tester.pumpAndSettle();
    expect(action.hitTestable(), findsOneWidget);
    source.complete = true;
    await tester.tap(action);
    await tester.pumpAndSettle();
    expect(vm.incomplete, isFalse);
  });

  testWidgets('取数失败出错误页，点重试再次触发 refresh', (tester) async {
    var calls = 0;
    final vm = await pumpList(tester, fetcher: _ThrowingSource(() => calls++));
    // 空态先点一次同步，取数失败 → 错误页。
    await tester.tap(find.text('立即同步'));
    await tester.pump();
    expect(calls, 1);
    expect(vm.error, isNotNull);
    // 错误页有重试按钮（文案为“重试”）。
    final retry = find.text('重试');
    expect(retry, findsOneWidget);
    await tester.tap(retry);
    await tester.pump();
    expect(calls, 2);
    vm.dispose();
    await tester.pumpAndSettle();
  });
}

class _CountingSource implements DeviceListSource {
  _CountingSource(this.onCall);
  final void Function() onCall;

  @override
  Future<List<DeviceInfo>> fetchDevices() async {
    onCall();
    return const [];
  }
}

class _ThrowingSource implements DeviceListSource {
  _ThrowingSource(this.onCall);
  final void Function() onCall;

  @override
  Future<List<DeviceInfo>> fetchDevices() async {
    onCall();
    throw const DeviceListFetchException('断网');
  }
}

/// 可切换完整／不完整结果的取数源（F-08）。
class _InventorySource implements DeviceListSource {
  bool complete = true;
  List<DeviceInfo> rows = const [
    DeviceInfo(nodeId: 'n1', name: '客厅电脑', online: true),
  ];

  @override
  Future<List<DeviceInfo>> fetchDevices() async =>
      DeviceInventory(rows, complete: complete);
}
