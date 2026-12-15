import 'dart:convert';
import 'dart:io';

import '../core/client_header.dart';
import '../core/license.dart';
import '../core/svc_urls.dart';
import 'points.dart' show ConsoleCookieProvider;

/// 许可服务客户端（2.3.1 阶段 D；契约 v231/license-api-contract.md §3/§7.5）。
///
/// 鉴权口径与 ExtService 相同：扩展服务认控制台会话 cookie，壳从 WebView
/// CookieManager 取到后手动附头（cookie 桥）。领取的无会话入口例外：体里带
/// 账号＋密码只核验不签发登录态（§7.5.3），故该请求不附 cookie。
/// 所有请求失败一律返回 null——调用方必须落诚实错误态，不许拿假数据冒充
/// 许可状态（无网/接口失败≠未激活）。
class LicenseClient {
  final ConsoleCookieProvider cookieProvider;
  final SvcUrls urls;

  /// 客户端版本头取值（B24）：主页注入 PackageInfo 读到的包版本。
  final String? clientVersion;

  /// 最近一次 401/403 的时间（B7：许可拉取同样区分登录已死与网络不通）。
  DateTime? lastAuthFailureAt;

  LicenseClient({required this.cookieProvider, SvcUrls? urls, this.clientVersion})
      : urls = urls ?? SvcUrls.instance;

  /// 发一次请求取回 (状态码, 响应体)；[withCookie]=false 时不附会话
  /// （领取无会话入口专用）。任何异常返回 null。
  Future<(int, String)?> _send(
    String method,
    String url, {
    Map<String, dynamic>? jsonBody,
    bool withCookie = true,
  }) async {
    String? cookie;
    if (withCookie) {
      cookie = await cookieProvider();
      if (cookie == null || cookie.isEmpty) return null;
    }
    HttpClient? client;
    try {
      client = HttpClient();
      client.connectionTimeout = const Duration(seconds: 8);
      final uri = Uri.parse(url);
      final req = method == 'POST'
          ? await client.postUrl(uri).timeout(const Duration(seconds: 8))
          : await client.getUrl(uri).timeout(const Duration(seconds: 8));
      applyClientVersionHeader(req, version: clientVersion);
      if (cookie != null) req.headers.set(HttpHeaders.cookieHeader, cookie);
      req.headers.set(HttpHeaders.acceptHeader, 'application/json');
      if (jsonBody != null) {
        req.headers.contentType = ContentType.json;
        req.write(jsonEncode(jsonBody));
      }
      final res = await req.close().timeout(const Duration(seconds: 8));
      final body = await res
          .transform(utf8.decoder)
          .join()
          .timeout(const Duration(seconds: 8));
      lastAuthFailureAt = authFailureStampAfterResponse(
        previous: lastAuthFailureAt,
        statusCode: res.statusCode,
        now: DateTime.now(),
      );
      return (res.statusCode, body);
    } catch (_) {
      return null;
    } finally {
      client?.close(force: true);
    }
  }

  /// 会话建立后立即上报设备码（契约 §3 写死时机，先于任何设备连接动作）。
  Future<DeviceReportResult?> deviceReport(String deviceCode) async {
    final r = await _send('POST', '${urls.licenseApiBase}/api/device-report',
        jsonBody: {'deviceCode': deviceCode, 'platform': 'mobile'});
    if (r == null || r.$1 != 200) return null;
    return DeviceReportResult.tryParse(r.$2);
  }

  /// 本人许可概览（付费与激活区 + 门裁决 + forceLogout 信号）。
  /// 401/403 与网络不通都回 null——要区分两者用 [fetchLicenseMeResult]
  ///（B7 返修：带 authDead 标记）。
  Future<LicenseMe?> fetchLicenseMe() async {
    final r = await fetchLicenseMeResult();
    return r.me;
  }

  /// 本人许可概览（带鉴权标记版，B7）：
  /// authDead=true＝服务端明确回了 401/403（登录已过期），调用方据此
  /// 显示「登录已过期，请重新登录」＋重新登录入口，而非空白占位；
  /// me==null 且 authDead==false＝网络不通/其他失败，按旧口径处理。
  /// [fetchLicenseMe] 保持旧签名供未认标记的调用方继续用（向后兼容）。
  Future<({LicenseMe? me, bool authDead})> fetchLicenseMeResult() async {
    final r = await _send('GET', '${urls.licenseApiBase}/api/me');
    if (r == null) return (me: null, authDead: false);
    if (r.$1 == 401 || r.$1 == 403) {
      return (me: null, authDead: true);
    }
    if (r.$1 != 200) return (me: null, authDead: false);
    return (me: LicenseMe.tryParse(r.$2), authDead: false);
  }

  // 写操作必须同时收到成功 HTTP 状态及明确业务成功；保留 400 等业务错误。
  LicenseOpResult? _operationResult((int, String)? response) {
    if (response == null) return null;
    final (status, body) = response;
    final result = LicenseOpResult.tryParse(body);
    if (result == null || (result.ok && (status < 200 || status >= 300))) {
      return null;
    }
    return result;
  }

  /// 绑定密钥到本机手机槽（契约 §3 bind；结果文案一律用服务端正式提示）。
  Future<LicenseOpResult?> bindKey(String key, String deviceCode) async {
    final r = await _send('POST', '${urls.licenseApiBase}/api/bind',
        jsonBody: {
          'key': key.trim(),
          'deviceCode': deviceCode,
          'platform': 'mobile',
        });
    return _operationResult(r);
  }

  /// 本人密钥列表（决策 #24 待兑换列表；只含掩码串）。
  /// 端点以服务端现行路由为准：GET /license/api/mykeys（ext-svc server.js
  /// 唯一注册路由；旧写法 /api/keys 无此路由、恒 404，矩阵 B10 修复）。
  Future<List<MyLicenseKey>?> fetchMyKeys() async {
    final r = await _send('GET', '${urls.licenseApiBase}/api/mykeys');
    if (r == null || r.$1 != 200) return null;
    return MyLicenseKey.tryParseList(r.$2);
  }

  /// 兑换KEY·粘贴兑换（决策 #24 统一入口 /license/api/redeem）：
  /// 外来未激活密钥走归属转移＋激活；本人未激活密钥走同一激活口径。
  Future<LicenseOpResult?> redeemKey(String key) async {
    final r = await _send('POST', '${urls.licenseApiBase}/api/redeem',
        jsonBody: {'key': key.trim()});
    return _operationResult(r);
  }

  /// 兑换KEY·待兑换列表一键兑换（凭 keyId，完整串不下发到列表）。
  Future<LicenseOpResult?> redeemKeyId(String keyId) async {
    final r = await _send('POST', '${urls.licenseApiBase}/api/redeem',
        jsonBody: {'keyId': keyId});
    return _operationResult(r);
  }

  /// 粘贴领取转赠密钥（契约 §7.5.3 唯一领取端点）。
  /// 已有控制台会话时走已登录入口（只带 key）；无会话时带账号＋密码核验
  /// （凭据只在本次请求体里，不落盘、不签发登录态）。
  Future<LicenseOpResult?> claimKey(
    String key, {
    String? username,
    String? password,
  }) async {
    final hasCreds = username != null &&
        username.isNotEmpty &&
        password != null &&
        password.isNotEmpty;
    final r = hasCreds
        ? await _send('POST', '${urls.licenseApiBase}/api/transfer/claim',
            jsonBody: {'username': username, 'password': password, 'key': key.trim()},
            withCookie: false)
        : await _send('POST', '${urls.licenseApiBase}/api/transfer/claim',
            jsonBody: {'key': key.trim()});
    return _operationResult(r);
  }
}
