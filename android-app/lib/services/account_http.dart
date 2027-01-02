import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../core/client_header.dart';
import 'probe.dart' show trustedHttpClient;

/// One monotonic deadline across the cookie bridge, connection, headers and
/// response. Never start another stage after the timeout has elapsed.
Future<(int, String)?> accountRequest(
  String method,
  String url, {
  required Future<String?> Function()? cookieProvider,
  String? clientVersion,
  Map<String, dynamic>? jsonBody,
  Duration timeout = const Duration(seconds: 8),
}) async {
  final clock = Stopwatch()..start();
  Duration remaining() {
    final left = timeout - clock.elapsed;
    if (left <= Duration.zero) throw TimeoutException('account request');
    return left;
  }

  Future<T> stage<T>(Future<T> Function() start) {
    final left = remaining();
    return start().timeout(left);
  }

  HttpClient? client;
  try {
    String? cookie;
    if (cookieProvider != null) {
      cookie = await stage(cookieProvider);
      if (cookie == null || cookie.isEmpty) return null;
    }
    final uri = Uri.parse(url);
    final http = trustedHttpClient(connectionTimeout: remaining());
    client = http;
    final req = await stage(
      () => method == 'POST' ? http.postUrl(uri) : http.getUrl(uri),
    );
    remaining();
    req.followRedirects = false;
    applyClientVersionHeader(req, version: clientVersion);
    if (cookie != null) req.headers.set(HttpHeaders.cookieHeader, cookie);
    req.headers.set(HttpHeaders.acceptHeader, 'application/json');
    if (jsonBody != null) {
      req.headers.contentType = ContentType.json;
      req.write(jsonEncode(jsonBody));
    }
    final res = await stage(req.close);
    final body = await stage(() => res.transform(utf8.decoder).join());
    return (res.statusCode, body);
  } catch (_) {
    return null;
  } finally {
    client?.close(force: true);
  }
}
