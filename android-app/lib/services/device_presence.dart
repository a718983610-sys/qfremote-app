import 'dart:convert';

import '../core/constants.dart';
import '../core/session_stage.dart';
import '../core/svc_urls.dart';
import 'points.dart' show ConsoleCookieProvider;
import 'account_http.dart';

/// 设备预检与会话快照校验（2.4.5，A5/A7/A9）——原生 HTTP 层。
///
/// 预检接口（网页/服务端线实现，契约已定）：
/// `GET /api/device/presence?nodeid=<裸 nodeid>`，8 秒超时，
/// 出参 {ok, code, nodeid, name, online, fresh, lastAgentPong,
/// lastAgentPongAgeMs, serverTime}，code 为 ONLINE/STALE/OFFLINE/
/// NOT_FOUND/TIMEOUT/UNKNOWN。
/// QF-07（3.0.0 中组）：服务端明确说登录已过期（401），与网络不通
/// 不是一回事——调用方须弹「登录已过期」而不是「设备离线」。
class AuthExpiredException implements Exception {
  final int statusCode;
  const AuthExpiredException(this.statusCode);
  @override
  String toString() => 'AuthExpiredException(HTTP $statusCode)';
}

class PresenceAccessDenied implements Exception {
  const PresenceAccessDenied();
}

class DevicePresenceClient {
  final ConsoleCookieProvider cookieProvider;
  final Duration timeout;

  DevicePresenceClient({
    required this.cookieProvider,
    this.timeout = const Duration(seconds: 8),
  });

  /// 打开会话前预检：失败（offline/timeout）时调用方不挂 iframe，
  /// 直接弹原生卡（见 session_stage.classifyPreflight）。
  /// 返回 null＝接口本身没在 8 秒内给可信结论（按 PREFLIGHT_TIMEOUT 计）。
  /// 401 要求重新登录。403 表示本次访问被拒，保留当前登录。
  Future<DevicePresence?> fetchPresence(String nodeid) async {
    final result = await accountRequest(
      'GET',
      '$kServerOrigin/api/device/presence?nodeid=${Uri.encodeQueryComponent(bareNodeId(nodeid))}',
      cookieProvider: cookieProvider,
      timeout: timeout,
    );
    if (result == null) return null;
    if (result.$1 == 401) throw const AuthExpiredException(401);
    if (result.$1 == 403) throw const PresenceAccessDenied();
    if (result.$1 != 200) return null;
    try {
      return DevicePresence.parse(result.$2);
    } catch (_) {
      return null;
    }
  }
}

enum SnapshotCheck { alive, authDead, accessDenied, unreachable }

/// Only an explicit 401 can invalidate stored credentials. A permission
/// denial stops this attempt without resubmitting a password or cookie.
Future<SnapshotCheck> verifySnapshotAlive(
  String cookieHeader, {
  Duration timeout = const Duration(seconds: 8),
}) async {
  final result = await accountRequest(
    'GET',
    '${SvcUrls.instance.licenseApiBase}/api/me',
    cookieProvider: () async => cookieHeader,
    timeout: timeout,
  );
  if (result == null) return SnapshotCheck.unreachable;
  if (result.$1 == 401) return SnapshotCheck.authDead;
  if (result.$1 == 403) return SnapshotCheck.accessDenied;
  if (result.$1 == 200) {
    try {
      final data = jsonDecode(result.$2);
      if (data is Map && data['ok'] == true) return SnapshotCheck.alive;
    } catch (_) {
      return SnapshotCheck.unreachable;
    }
  }
  return SnapshotCheck.unreachable;
}
