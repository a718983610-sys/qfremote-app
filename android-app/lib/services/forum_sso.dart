import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../core/client_header.dart';

enum ForumAccess {
  signedIn,
  exchange,
  manualLogout,
  needsLogin,
  denied,
  unavailable,
  cancelled,
}

typedef ForumOpen = ({ForumAccess status, Uri url});

/// Use only the current console session to obtain a single-use forum URL.
/// Never resubmit a stored password after a refusal or a network failure.
class ForumSso {
  final HttpClient Function() _clientFactory;
  final Duration timeout;

  ForumSso({
    HttpClient Function()? clientFactory,
    this.timeout = const Duration(milliseconds: 2500),
  }) : _clientFactory = clientFactory ?? (() => HttpClient());

  Future<ForumOpen> open(
    Uri destination, {
    required Future<Map<String, String>> Function() cookies,
    required bool rememberDevice,
    required bool Function() current,
  }) async {
    final manualPage = destination.replace(
      queryParameters: {...destination.queryParameters, 'signin': 'manual'},
    );
    ForumOpen stop(ForumAccess status) => (status: status, url: manualPage);
    if (!current()) return stop(ForumAccess.cancelled);
    final client = _clientFactory();
    final clock = Stopwatch()..start();
    var cancelled = false;
    bool active() => !cancelled && current() && clock.elapsed < timeout;
    ForumOpen inactive() =>
        stop(current() ? ForumAccess.unavailable : ForumAccess.cancelled);

    Future<ForumOpen> run() async {
      final jar = await cookies();
      if (!active()) return inactive();

      Future<({int status, Map data})> request(
        String route, {
        bool token = false,
      }) async {
        final endpoint = destination.resolve('/api/forum/$route');
        final req = await (token
            ? client.postUrl(endpoint)
            : client.getUrl(endpoint));
        if (!active()) {
          req.done.ignore();
          req.abort();
          throw const HttpException('Cancelled');
        }
        req.followRedirects = false;
        applyClientVersionHeader(req);
        final values = [
          for (final key
              in (token
                  ? ['xid', 'xid.sig', 'qfr_frm_out']
                  : ['qfr_frm', 'qfr_frm_out']))
            if ((jar[key] ?? '').isNotEmpty &&
                !jar[key]!.contains(RegExp(r'[;\r\n]')))
              '$key=${jar[key]}',
        ];
        if (values.isNotEmpty) {
          req.headers.set(HttpHeaders.cookieHeader, values.join('; '));
        }
        if (token) {
          req.headers.contentType = ContentType.json;
          req.write(jsonEncode({'remember': rememberDevice}));
        }
        final response = await req.close();
        final data = jsonDecode(await utf8.decoder.bind(response).join());
        if (data is! Map) throw const FormatException();
        return (status: response.statusCode, data: data);
      }

      if ((jar['qfr_frm'] ?? '').isNotEmpty) {
        final me = await request('me');
        if (!active()) return inactive();
        if (me.status == 403) return stop(ForumAccess.denied);
        if (me.status != 200 ||
            me.data['ok'] != true ||
            !me.data.containsKey('user')) {
          return stop(ForumAccess.unavailable);
        }
        final user = me.data['user'];
        if (user is String && user.trim().isNotEmpty) {
          return (status: ForumAccess.signedIn, url: destination);
        }
      }
      if (jar['qfr_frm_out'] == '1') return stop(ForumAccess.manualLogout);
      if ((jar['xid'] ?? '').isEmpty || (jar['xid.sig'] ?? '').isEmpty) {
        return stop(ForumAccess.needsLogin);
      }
      if (!active()) return inactive();
      final credential = await request('sso-token', token: true);
      if (!active()) return inactive();
      if (credential.status == 403) return stop(ForumAccess.denied);
      if (credential.status == 401) {
        return stop(
          credential.data['code'] == 'FORUM_SIGNED_OUT'
              ? ForumAccess.manualLogout
              : ForumAccess.needsLogin,
        );
      }
      final token = credential.data['token'];
      if (credential.status != 200 ||
          credential.data['ok'] != true ||
          token is! String ||
          token.isEmpty) {
        return stop(ForumAccess.unavailable);
      }
      return (
        status: ForumAccess.exchange,
        url: destination
            .resolve('/api/forum/sso-login')
            .replace(queryParameters: {'token': token}),
      );
    }

    try {
      client.connectionTimeout = timeout;
      return await run().timeout(timeout, onTimeout: inactive);
    } catch (_) {
      return inactive();
    } finally {
      cancelled = true;
      client.close(force: true);
    }
  }
}

String? parseForumMeUser(String body) {
  try {
    final data = jsonDecode(body);
    if (data is Map && data['user'] is String) {
      final u = (data['user'] as String).trim();
      return u.isEmpty ? null : u;
    }
  } catch (_) {
    // 非 JSON 按未登录处理
  }
  return null;
}

/// 从一组 Set-Cookie 头里取指定 cookie 的值（取第一段 name=value）。
String? extractSetCookieValue(List<String> setCookieHeaders, String name) {
  for (final header in setCookieHeaders) {
    for (final part in header.split(',')) {
      final seg = part.trim();
      if (seg.startsWith('$name=')) {
        var value = seg.substring(name.length + 1);
        final semi = value.indexOf(';');
        if (semi >= 0) value = value.substring(0, semi);
        value = value.trim();
        return value.isEmpty ? null : value;
      }
    }
  }
  return null;
}
