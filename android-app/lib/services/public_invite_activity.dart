import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import '../core/client_header.dart';
import '../core/svc_urls.dart';
import 'probe.dart';

/// 纯公开状态，不代表本人参与资格。北京时间 2030-01-01 含当天。
enum PublicInviteActivity {
  open,
  notLaunched,
  ended,
  unavailable;

  static final endExclusive = DateTime.utc(2030, 1, 1, 16);
  static bool endedAt(DateTime now) => !now.isBefore(endExclusive);

  static PublicInviteActivity decode(List<int> bytes, DateTime now) {
    if (endedAt(now)) return ended;
    if (bytes.length > PublicInviteReader.limit) return unavailable;
    try {
      final body = jsonDecode(utf8.decode(bytes));
      if (body is! Map ||
          body['ok'] != true ||
          body['endInclusive'] != '2030-01-01' ||
          body['automaticExtension'] != false) {
        return unavailable;
      }
      return switch ((body['state'], body['entranceVisible'])) {
        ('open', true) => open,
        ('not_launched', false) => notLaunched,
        ('ended', false) => ended,
        _ => unavailable,
      };
    } on FormatException {
      return unavailable;
    }
  }
}

/// 仅为一张可见卡片服务。每次新建无凭据客户端，不使用会话桥或 WebView。
class PublicInviteReader {
  static const limit = 16384;
  HttpClient? _active;
  Timer? _timeout;
  Completer<PublicInviteActivity>? _cancelled;

  void cancel() {
    _timeout?.cancel();
    _timeout = null;
    _cancelled?.complete(PublicInviteActivity.unavailable);
    _cancelled = null;
    final previous = _active;
    _active = null;
    previous?.close(force: true);
  }

  Future<PublicInviteActivity> fetch({
    required DateTime Function() now,
    required String version,
  }) async {
    cancel();
    if (PublicInviteActivity.endedAt(now())) return PublicInviteActivity.ended;
    HttpClient? client;
    try {
      client = trustedHttpClient(
        connectionTimeout: const Duration(seconds: 10),
      );
      _active = client;
      // 强制关闭连接未必能立即唤醒等待中的平台 Future；
      // 给卡片可同步取消的截止定时器，离页即释放，不等待慢响应。
      final stopped = _cancelled = Completer<PublicInviteActivity>();
      _timeout = Timer(const Duration(seconds: 15), cancel);
      final result = await Future.any([
        _read(client, version, now),
        stopped.future,
      ]);
      if (!identical(client, _active)) return PublicInviteActivity.unavailable;
      return PublicInviteActivity.endedAt(now())
          ? PublicInviteActivity.ended
          : result;
    } catch (_) {
      return PublicInviteActivity.endedAt(now())
          ? PublicInviteActivity.ended
          : PublicInviteActivity.unavailable;
    } finally {
      if (identical(client, _active)) cancel();
    }
  }

  Future<PublicInviteActivity> _read(
    HttpClient client,
    String version,
    DateTime Function() now,
  ) async {
    final endpoint = SvcUrls.publicInviteStatus;
    final request = await client.getUrl(endpoint);
    if (!identical(client, _active) || request.uri != endpoint) {
      return PublicInviteActivity.unavailable;
    }
    request
      ..followRedirects = false
      ..maxRedirects = 0
      ..persistentConnection = false;
    request.headers.set(HttpHeaders.acceptHeader, 'application/json');
    request.headers.set(HttpHeaders.cacheControlHeader, 'no-cache, no-store');
    applyClientVersionHeader(request, version: version);
    final response = await request.close();
    if (response.statusCode != HttpStatus.ok ||
        response.isRedirect ||
        response.redirects.isNotEmpty ||
        response.headers.contentType?.mimeType.toLowerCase() !=
            'application/json' ||
        (response.headers.value('age') ?? '0') != '0' ||
        response.contentLength > limit) {
      return PublicInviteActivity.unavailable;
    }
    final bytes = BytesBuilder(copy: false);
    await for (final chunk in response) {
      if (!identical(client, _active) || bytes.length + chunk.length > limit) {
        return PublicInviteActivity.unavailable;
      }
      bytes.add(chunk);
    }
    return PublicInviteActivity.decode(bytes.takeBytes(), now());
  }
}
