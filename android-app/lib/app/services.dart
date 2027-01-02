import 'dart:async';

import 'package:flutter/foundation.dart';

import '../data/db/app_database.dart';
import '../data/repositories/device_repository.dart';
import '../data/repositories/sync_repository.dart';
import '../data/services/api_client.dart';
import '../data/services/device_list_fetcher.dart';
import '../ui/features/devices/device_list_view_model.dart';

/// A-05 DI 注册表（Invoice Ninja v2 `Services.build` 模式：手动单例注册表，
/// 不用 Dagger/Hilt/Riverpod；ViewModel 构造器注入，不直接读 Services）。
///
/// 构建顺序：数据库 → 网络层（可整体重建）→ 发件箱通道 → 仓库 → ViewModel。
/// UI 层只从这里取 ViewModel/Repository，绝不自己 new 数据库或 HttpClient。
class Services {
  Services._({
    required this.db,
    required this.apiClient,
    required this.syncRepository,
    required this.deviceRepository,
  });

  final QfDatabase db;
  final QfApiClient apiClient;
  final SyncRepository syncRepository;
  final DeviceRepository deviceRepository;

  static Future<Services> build({
    QfDatabase? db,
    QfApiClient? apiClient,
    OutboxTransport? transport,
    Future<void> Function()? onUnauthorized,
    String? baseUrl,
    int Function()? authGeneration,
  }) async {
    final database = db ?? await QfDatabase.open();
    final api =
        apiClient ??
        QfApiClient(
          baseUrl: baseUrl ?? defaultApiBaseUrl(),
          onUnauthorized: onUnauthorized,
          authGeneration: authGeneration,
        );
    final outbox = transport ?? HttpOutboxTransport(api);
    final sync = SyncRepository(database, outbox);
    final devices = DeviceRepository(database, sync);
    return Services._(
      db: database,
      apiClient: api,
      syncRepository: sync,
      deviceRepository: devices,
    );
  }

  /// 测试用内存构建（不碰文件系统、不碰网络）。
  static Services memory({OutboxTransport? transport}) {
    final database = QfDatabase.memory();
    final api = QfApiClient(baseUrl: 'https://example.invalid');
    final outbox = transport ?? _NullOutboxTransport();
    final sync = SyncRepository(database, outbox);
    final devices = DeviceRepository(database, sync);
    return Services._(
      db: database,
      apiClient: api,
      syncRepository: sync,
      deviceRepository: devices,
    );
  }

  /// 设备列表 ViewModel（第 2 轮 #2：main.dart 接线时传入取数器；
  /// 不传时 ViewModel 的 refresh() 报“同步服务未就绪”）。
  /// 注意：每次调用都新建一个 ViewModel（新建流订阅），调用方
  /// （main.dart）须缓存复用，不得每帧新建。
  DeviceListViewModel deviceListViewModel({DeviceListSource? fetcher}) =>
      DeviceListViewModel(deviceRepository, fetcher: fetcher);

  /// 当前网络层基址（A-06：重建前后对比用）。
  String get apiBaseUrl => apiClient.baseUrl;

  /// 换节点/换接入域名：网络层整体重建（A-06），仓库与 ViewModel 不动。
  void rebuildNetwork({required String baseUrl}) {
    apiClient.rebuild(baseUrl: baseUrl);
  }

  Future<void>? _closing;
  Future<void> dispose() => _closing ??= _close();
  Future<void> _close() async {
    apiClient.dispose();
    await db.close();
  }
}

class _NullOutboxTransport implements OutboxTransport {
  @override
  Future<OutboxResult> send(OutboxEntry entry) async =>
      const OutboxResult.networkError();
}

/// 顶层 Services 持有者（ChangeNotifier 式单例，供 main.dart 在 _boot 里
/// 构建后下发；失败时为 null，UI 走降级态，绝不挡 runApp）。
class ServicesHolder extends ChangeNotifier {
  Services? _services;
  Services? get services => _services;

  bool _closed = false;
  int _request = 0;

  void _release(Services? value) {
    if (value == null) return;
    unawaited(value.dispose().catchError((Object _) {
      debugPrint('QFSERVICES close failed');
    }));
  }

  void set(Services s) {
    if (_closed) {
      _release(s);
      return;
    }
    if (identical(_services, s)) return;
    final previous = _services;
    _services = s;
    _release(previous);
    notifyListeners();
  }

  @override
  void dispose() {
    if (_closed) return;
    _closed = true;
    _release(_services);
    _services = null;
    super.dispose();
  }
}

/// 启动接线（A-05/A-06，第 1 轮）：在 main.dart `_boot()` 里构建 Services
/// 并挂到 [ServicesHolder]；构建失败时返回 null（不抛），调用方走降级态
/// （WebView 仍是生产路径，绝不挡 runApp／启动画面）。
/// 已超时、页面已关闭或被新一次启动取代的结果必须关闭，不再交给 UI。
Future<Services?> buildServicesForBoot({
  required ServicesHolder holder,
  required String baseUrl,
  Future<Services> Function()? build,
  Duration timeout = const Duration(seconds: 10),
  void Function(Object error)? onError,
}) async {
  if (holder._closed) return null;
  final request = ++holder._request;
  var expired = false;
  try {
    final pending = build == null ? Services.build(baseUrl: baseUrl) : build();
    return await pending.then<Services?>((services) {
      if (expired || holder._closed || holder._request != request) {
        if (!identical(holder.services, services)) holder._release(services);
        return null;
      }
      holder.set(services);
      return services;
    }).timeout(timeout, onTimeout: () {
      expired = true;
      throw TimeoutException('Services startup timed out', timeout);
    });
  } catch (e) {
    onError?.call(e);
    return null;
  }
}

/// 退出清库（A-05 接线硬门槛）：清掉 Services 持有的全部本地数据
/// （Drift 库：设备／发件箱／ID 映射），防止跨账号残留。
/// [services] 为 null（降级启动、从未构建）时直接返回，不抛错。
/// 注意：只清数据行，不关库、不 dispose——退出后应用继续跑（登录页），
/// 下个账号登录复用同一 Services／同一库连接。
Future<void> clearServicesDataForLogout(Services? services) async {
  if (services == null) return;
  await services.db.clearAllData();
}
