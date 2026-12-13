import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../../data/repositories/device_repository.dart';
import '../../../data/repositories/sync_repository.dart';
import '../../../data/services/api_client.dart';
import '../../../data/services/device_list_fetcher.dart';

/// 设备列表 ViewModel（A-05 五层 MVVM 的 ViewModel 层）：
/// 每个页面一个不可变 State 类＋一个事件入口，异步操作统一包成
/// Loading/Success/Failure 三态，不要到处 setState 零散改字段。
/// 只留 ChangeNotifier，不引 bloc/Riverpod/Redux。
///
/// 读库方式：一次性读（[DeviceRepository.allDevices]），不用 Drift 流。
/// 原因——Drift 流取消订阅时内部 `Timer.run`（markAsClosed）会留一个
/// 零时定时器；VM 随 HomePage 卸载时 dispose，冷启槽位 widget 测试
/// 在树卸载后校验定时器会直接失败（实测 3 项）。生产里零时定时器
/// 本无害，但为保全量套件全绿，本轮改一次性读＋每次写操作后重读。
/// 代价：后台同步写库时列表不会自动推新，进槽／下拉刷新时重读即
/// 可见；如后续要恢复流式推送，须同步改冷启测试去 await 关闭 DB
///（Drift 官方口径），再恢复订阅。
class DeviceListViewModel extends ChangeNotifier {
  DeviceListViewModel(
    this._repository, {
    DeviceListSource? fetcher,
    Future<void> Function(Future<void> Function())? runSerialized,
  }) : _fetcher = fetcher,
       _runSerialized = runSerialized ?? ((op) => op()) {
    unawaited(_load());
  }

  final DeviceRepository _repository;

  /// 取数器（第 2 轮 #2 接线时由 main.dart 注入；测试可传假实现）。
  /// 为空时 [refresh] 报“同步服务未就绪”，不静默无操作。
  final DeviceListSource? _fetcher;

  /// 写操作串行器（第 2 轮 #2：DeviceList 写库须进 main.dart 的
  /// _authChain 顺序，否则与退出清库交叉会丢新账号数据；测试不传时
  /// 直接执行）。所有写库入口（刷新／改名／分组）都走这里。
  final Future<void> Function(Future<void> Function()) _runSerialized;

  List<DeviceInfo> _devices = [];
  bool _loading = true;
  String? _error;
  int _pendingCount = 0;
  bool _refreshing = false;
  Set<String> _confirmedIds = const {};
  int _readVersion = 0;

  // 数据库中的在线位只是缓存。已接取数器的页面还要看到本轮的状态证据。
  bool hasCurrentStatus(DeviceInfo device) =>
      !_disposed && !_refreshing && _error == null &&
      (_fetcher == null || _confirmedIds.contains(device.nodeId));

  // 旧控件的点击可能晚于刷新或账号解绑，事件交付前再核对当前行实例。
  bool canOpen(DeviceInfo device) =>
      device.online && hasCurrentStatus(device) && _devices.contains(device);

  /// F-08：最近一轮刷新是否只拿到部分结果（部分设备解析／resolve
  /// 失败，[DeviceInventory.complete] 为假）。为真时列表里混有未
  /// 更新的旧数据，UI 必须明示「未更新」，不许冒充全量最新；
  /// 下一轮完整刷新成功后才清掉。
  bool _incomplete = false;

  /// 构造时的一次性读是 unawaited 的；若读完前 VM 已 dispose，
  /// 其 notifyListeners 必须静默丢弃（否则 ChangeNotifier 抛错）。
  bool _disposed = false;

  @override
  void notifyListeners() {
    if (_disposed) return;
    super.notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _devices = [];
    _confirmedIds = const {};
    _pendingCount = 0;
    _error = null;
    _incomplete = false;
    super.dispose();
  }

  List<DeviceInfo> get devices => List.unmodifiable(_devices);
  bool get loading => _loading;
  String? get error => _error;
  int get pendingCount => _pendingCount;

  /// 正在向服务端拉取（下拉刷新／首次进入时为真）。
  bool get refreshing => _refreshing;

  /// F-08：最近一轮刷新是否不完整（部分解析失败、列表含未更新
  /// 的旧数据）。UI 据此显示未更新提示。
  bool get incomplete => _incomplete;

  List<DeviceInfo> get onlineDevices =>
      _devices.where((d) => d.online && hasCurrentStatus(d)).toList();
  List<DeviceInfo> get offlineDevices =>
      _devices.where((d) => !d.online && hasCurrentStatus(d)).toList();

  /// 从库里一次性读一轮（构造／写操作后调用）。
  Future<void> _load() async {
    if (_disposed) return;
    final version = ++_readVersion;
    try {
      final rows = await _repository.allDevices();
      if (_disposed || version != _readVersion) return;
      _devices = rows;
      _error = null;
    } catch (_) {
      if (_disposed || version != _readVersion) return;
      _error = '无法读取本机设备列表，请重试。';
    } finally {
      if (!_disposed && version == _readVersion) {
        _loading = false;
        notifyListeners();
      }
    }
  }

  /// 从服务端拉一轮全量写库（含 #8 删除对账）。
  /// 取数失败时留旧列表、置 error（调用方重试）；写库走串行链。
  Future<void> refresh() async {
    if (_disposed) return;
    if (_refreshing) return;
    // 初次缓存读取有可能迟于网络失败，不能把失败覆盖成可操作的旧行。
    ++_readVersion;
    _confirmedIds = const {};
    final fetch = _fetcher;
    if (fetch == null) {
      _loading = false;
      _error = '设备同步服务未就绪';
      notifyListeners();
      return;
    }
    _refreshing = true;
    notifyListeners();
    try {
      final infos = await fetch.fetchDevices();
      if (_disposed) return;
      // F-08：部分解析失败（complete 为假）不只影响删除对账，
      // 还要暴露给 UI 显示未更新提示；完整一轮才清掉。
      _incomplete = infos is DeviceInventory && !infos.complete;
      await _runSerialized(() async {
        if (_disposed) return;
        await _repository.refreshFromServer(infos,
            complete: infos is! DeviceInventory || infos.complete);
      });
      if (_disposed) return;
      _error = null;
      await _load();
      await refreshPendingCount();
      if (_disposed || _error != null) return;
      if (infos is DeviceInventory) _confirmedIds = infos.confirmedIds;
    } catch (e) {
      if (_disposed) return;
      _error = switch (e) {
        UnauthorizedException() => '登录状态已失效，请重新登录。',
        TimeoutException() => '同步设备超时，请检查网络后重试。',
        FormatException() => '设备列表响应异常，请稍后重试。',
        DeviceListFetchException() => e.message,
        _ => '设备列表同步失败，请稍后重试。',
      };
    } finally {
      _loading = false;
      _refreshing = false;
      notifyListeners();
    }
  }

  /// 改名事件入口（写操作先落库回显、再进 outbox）。
  Future<void> rename(String nodeId, String name) async {
    if (_disposed) return;
    await _runSerialized(() async { if (!_disposed) await _repository.rename(nodeId, name); });
    await _load();
    await refreshPendingCount();
  }

  Future<void> setGroup(String nodeId, String group) async {
    if (_disposed) return;
    await _runSerialized(() async { if (!_disposed) await _repository.setGroup(nodeId, group); });
    await _load();
    await refreshPendingCount();
  }

  Future<DrainResult> syncNow() async {
    var result = const DrainResult(sent: 0, dead: 0, remaining: 0);
    if (_disposed) return result;
    await _runSerialized(() async { if (!_disposed) result = await _repository.drainOutbox(); });
    await _load();
    await refreshPendingCount();
    return result;
  }

  Future<void> refreshPendingCount() async {
    if (_disposed) return;
    final count = await _repository.pendingSyncCount();
    if (_disposed) return;
    _pendingCount = count;
    notifyListeners();
  }
}
