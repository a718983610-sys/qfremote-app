import 'dart:async';
import 'dart:collection';

import 'request_budget.dart';

import '../repositories/device_repository.dart';
import '../services/api_client.dart';
import '../../services/points.dart' show ConsoleCookieProvider;

/// 设备列表取数源（接口）：生产实现是 [DeviceListFetcher]，测试用假实现。
abstract class DeviceListSource {
  /// 拉一轮服务端设备全量（带 nodeId）。
  /// 返回空列表＝服务端明确说零设备；取数失败抛错。
  Future<List<DeviceInfo>> fetchDevices();
}

/// Known rows plus proof of whether the response can authorize removals.
class DeviceInventory extends UnmodifiableListView<DeviceInfo> {
  final bool complete;
  // Only evidence from this exact stats response. Never persisted with cache.
  final Set<String> confirmedIds;
  DeviceInventory(super.source, {
    required this.complete,
    this.confirmedIds = const {},
  });
}

/// /home/api/stats 已带账号内的逐行 nodeid 和 stale。同名、同在线状态
/// 不能证明是同一台设备。旧版整包无标识时保留按名查阅兼容，但其结果
/// 不作为已核实状态，也不能据此进入会话。失败与部分成功均不能清库。
class DeviceListFetcher implements DeviceListSource {
  DeviceListFetcher({
    required this.apiClient,
    required this.cookieProvider,
    this.expectedOwner,
    this.isCurrent,
    this.onOwnerLost,
    this.timeout = const Duration(seconds: 10),
  });

  final QfApiClient apiClient;
  final ConsoleCookieProvider cookieProvider;
  final Duration timeout;
  final String? expectedOwner;
  final bool Function()? isCurrent;

  void _checkOwner() {
    if (isCurrent?.call() == false) throw const RequestSuperseded();
  }
  final void Function()? onOwnerLost;

  /// 拉一轮服务端设备全量，返回带 nodeId 的 [DeviceInfo] 列表。
  /// 返回空列表＝服务端明确说零设备（调用方可据此做 #8 删除对账）；
  /// 取数失败抛错（调用方不得把失败当空列表）。
  @override
  Future<List<DeviceInfo>> fetchDevices() async {
    _checkOwner();
    final budget = RequestBudget(timeout);
    final left = budget.remaining;
    final cookie = await cookieProvider().timeout(left);
    _checkOwner();
    final headers = <String, String>{
      if (cookie != null && cookie.isNotEmpty) 'Cookie': cookie,
    };
    late final Map<String, Object?> stats;
    try {
      stats = await apiClient.getJson('/home/api/stats', headers: headers, timeout: budget.remaining);
    } on UnauthorizedException {
      _checkOwner();
      onOwnerLost?.call();
      rethrow;
    }
    _checkOwner();
    if (expectedOwner != null && stats['user'] != expectedOwner) {
      onOwnerLost?.call();
      throw const DeviceListFetchException('设备列表的账号已变更，请重新核实。');
    }
    if (stats['ok'] != true) {
      throw const DeviceListFetchException('设备列表响应尚未核实。');
    }
    final raw = stats['devices'];
    if (raw == null) {
      // devices 为 null＝服务端没取到节点图（nodesByMesh 为 null），
      // 不是“零设备”——抛错，绝不按空列表删库。
      throw const DeviceListFetchException('设备列表暂时取不到。');
    }
    if (raw is! List) {
      throw const DeviceListFetchException('设备列表响应格式异常。');
    }
    // 不以另一轮按名查询补齐混合快照，否则同名设备会串行。
    if (raw.any((row) => row is Map && row.containsKey('nodeid'))) {
      return _identifiedInventory(raw);
    }
    // 按名去重：同名设备只 resolve 一次。
    final byName = <String, List<Map<String, Object?>>>{};
    for (final item in raw) {
      if (item is! Map<String, Object?>) continue;
      final name = (item['name'] as String? ?? '').trim();
      if (name.isEmpty) continue;
      byName.putIfAbsent(name, () => []).add(item);
    }
    TimeoutException? timeoutError;
    final resolved = await Future.wait(
      byName.keys.map((name) async {
        try {
          return await _resolveName(name, headers, budget);
        } on TimeoutException catch (error) {
          timeoutError = error;
          return const <_ResolvedDevice>[];
        }
      }),
      eagerError: true,
    );
    _checkOwner();
    final out = <DeviceInfo>[];
    var i = 0;
    for (final name in byName.keys) {
      final candidates = resolved[i++];
      final items = byName[name]!;
      // 旧版只供查阅。同名同状态无法区分，不按候选顺序猜测。
      final unused = List<_ResolvedDevice>.from(candidates);
      for (final item in items) {
        final os = item['os'] as String? ?? '';
        final group = item['group'] as String? ?? '';
        final online = item['online'] as bool? ?? false;
        final lastSeen = _parseLastSeen(item['lastAgentPong']);
        final pick = _pickCandidate(unused, online);
        if (pick == null) continue;
        out.add(
          DeviceInfo(
            nodeId: pick.nodeId,
            name: name,
            os: os,
            groupName: group,
            online: online,
            lastSeen: lastSeen,
          ),
        );
      }
    }
    // 去重：同一 nodeId 只留一行（先到者为准）。
    final seen = <String>{};
    final rows = out.where((d) => seen.add(d.nodeId)).toList();
    // 仅明确空清单能对账删除；按名补出的非空清单不是完整身份快照。
    if (rows.isEmpty && timeoutError != null) throw timeoutError!;
    return DeviceInventory(rows, complete: raw.isEmpty);
  }

  static final _invalidId = RegExp(r'[^A-Za-z0-9@$_-]');

  static DeviceInventory _identifiedInventory(List<Object?> raw) {
    final rows = <String, DeviceInfo>{};
    final confirmed = <String>{};
    final conflicts = <String>{};
    for (final item in raw) {
      if (item is! Map<String, Object?>) continue;
      final id = item['nodeid'];
      if (id is! String || id.isEmpty || _invalidId.hasMatch(id)) continue;
      final name = item['name'];
      final online = item['online'];
      final os = item['os'] ?? '';
      final group = item['group'] ?? '';
      if (name is! String || name.trim().isEmpty || online is! bool ||
          os is! String || group is! String) {
        conflicts.add(id);
        continue;
      }
      final current = !online || item['stale'] == false;
      final prior = rows[id];
      if (prior != null) {
        // 同一节点可能来自多个分组。关键字段冲突时不能按第一条决定。
        if (prior.name != name.trim() || prior.os != os ||
            prior.online != online || current != confirmed.contains(id)) {
          conflicts.add(id);
        }
        continue;
      }
      rows[id] = DeviceInfo(
        nodeId: id,
        name: name.trim(),
        os: os,
        groupName: group,
        online: online,
        lastSeen: _parseLastSeen(item['lastAgentPong']),
      );
      if (current) confirmed.add(id);
    }
    for (final id in conflicts) {
      rows.remove(id);
      confirmed.remove(id);
    }
    return DeviceInventory(
      rows.values.toList(),
      complete: rows.length == raw.length,
      confirmedIds: Set.unmodifiable(confirmed),
    );
  }

  /// 单条可展示；多条只接受唯一相符状态。
  /// 挑完即移除——一个 nodeId 一轮只认一个 stats 项。
  static _ResolvedDevice? _pickCandidate(
    List<_ResolvedDevice> unused,
    bool online,
  ) {
    if (unused.length == 1) return unused.removeLast();
    final matching = unused.where((c) => c.online == online);
    if (matching.length != 1) return null;
    final match = matching.single;
    unused.remove(match);
    return match;
  }

  /// 按名查 nodeId：ok／OFFLINE 取 nodeid；AMBIGUOUS 取全部
  /// candidates（带 online，供同名多台时配对）；其他情况
  /// （NOT_FOUND／TIMEOUT／网络错）返回空列表（本轮跳过该设备，
  /// 不删本地旧行）。
  Future<List<_ResolvedDevice>> _resolveName(
    String name, Map<String, String> headers, RequestBudget budget,
  ) async {
    // Use the same session snapshot as stats for this whole inventory.
    try {
      _checkOwner();
      final res = await apiClient.getJson(
        '/api/device/resolve?name=${Uri.encodeQueryComponent(name)}',
        headers: headers,
        timeout: budget.remaining,
      );
      _checkOwner();
      final nodeId = (res['nodeid'] as String?)?.trim();
      if ((res['ok'] == true || res['code'] == 'OFFLINE') &&
          nodeId != null && nodeId.isNotEmpty) {
        return [_ResolvedDevice(nodeId, res['online'] as bool? ?? false)];
      }
      final candidates = res['candidates'];
      if (res['code'] == 'AMBIGUOUS' && candidates is List) {
        if (candidates.any((c) => c is! Map<String, Object?> ||
            c['nodeid'] is! String || (c['nodeid'] as String).trim().isEmpty)) {
          return const [];
        }
        return candidates
            .whereType<Map<String, Object?>>()
            .map(
              (c) => _ResolvedDevice(
                (c['nodeid'] as String).trim(),
                c['online'] as bool? ?? false,
              ),
            )
            .where((c) => c.nodeId.isNotEmpty)
            .toList();
      }
      return const [];
    } on UnauthorizedException {
      _checkOwner();
      onOwnerLost?.call();
      rethrow;
    } on TimeoutException {
      rethrow;
    } on RequestSuperseded {
      rethrow;
    } catch (_) {
      return const [];
    }
  }

  /// stats 的 lastAgentPong 是毫秒 epoch（服务端最后一次亲眼见到它
  /// 在线）；没有则 lastSeen 为空。
  static DateTime? _parseLastSeen(Object? value) {
    if (value is num && value.isFinite && value <= 8640000000000000) {
      final ms = value.toInt();
      if (ms <= 0) return null;
      return DateTime.fromMillisecondsSinceEpoch(ms);
    }
    return null;
  }
}

/// 取数失败（stats 级别）：调用方不得把失败当空列表用。
class DeviceListFetchException implements Exception {
  final String message;
  const DeviceListFetchException(this.message);
  @override
  String toString() => 'DeviceListFetchException: $message';
}

/// resolve 结果：nodeId＋online（同名多台配对用）。
class _ResolvedDevice {
  const _ResolvedDevice(this.nodeId, this.online);
  final String nodeId;
  final bool online;
}
