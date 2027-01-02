import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/services/forum_sso.dart';

void main() {
  late HttpServer server;
  late Uri page;
  late List<({String path, String? cookie, String body})> seen;
  late Completer<void> started, resume;
  late Map<String, String> jar;
  var status = 200;
  String? stall, code, user;
  var current = true;
  setUp(() async {
    status = 200;
    stall = user = code = null;
    current = true;
    seen = [];
    started = Completer<void>();
    resume = Completer<void>();
    jar = {'xid': 'current', 'xid.sig': 'signed', 'unrelated': 'private'};
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    page = Uri.parse('http://127.0.0.1:${server.port}/forum?post=17');
    server.listen((req) async {
      final path = req.uri.path;
      final res = req.response;
      try {
        seen.add((
          path: path,
          cookie: req.headers.value(HttpHeaders.cookieHeader),
          body: await utf8.decoder.bind(req).join(),
        ));
        final me = path.endsWith('/me');
        res.statusCode = me ? 200 : status;
        res.headers.contentType = ContentType.json;
        res.bufferOutput = false;
        final value = me
            ? {'ok': true, 'user': user}
            : {'ok': status == 200, 'code': code, 'token': 'fixture+access'};
        final body = jsonEncode(value);
        res.write(body.substring(0, 1));
        await res.flush();
        if (path == stall) {
          if (!started.isCompleted) started.complete();
          await resume.future;
        }
        res.write(body.substring(1));
        await res.close();
      } on IOException {
        // Closing a timed out request is expected.
      }
    });
  });
  tearDown(() async {
    if (!resume.isCompleted) resume.complete();
    await server.close(force: true);
  });
  Future<ForumOpen> open({
    bool remember = false,
    Duration timeout = const Duration(seconds: 2),
  }) => ForumSso(timeout: timeout).open(
    page,
    cookies: () async => jar,
    rememberDevice: remember,
    current: () => current,
  );

  for (final remember in [false, true]) {
    test(
      'only the requested lifetime and current session go to the forum ($remember)',
      () async {
        final result = await open(remember: remember);
        expect(result.status, ForumAccess.exchange);
        expect(result.url.origin, page.origin);
        expect(result.url.path, '/api/forum/sso-login');
        expect(result.url.queryParameters['token'], 'fixture+access');
        expect(seen.single.path, '/api/forum/sso-token');
        expect(jsonDecode(seen.single.body), {'remember': remember});
        expect(seen.single.cookie, 'xid=current; xid.sig=signed');
      },
    );
  }
  for (final item in [
    (401, 'FORUM_SIGNED_OUT', ForumAccess.manualLogout),
    (401, 'CONSOLE_SIGN_IN_REQUIRED', ForumAccess.needsLogin),
    (403, 'FORUM_ACCESS_DENIED', ForumAccess.denied),
    (503, 'CONSOLE_UNAVAILABLE', ForumAccess.unavailable),
  ]) {
    test('no password or redirect fallback on ${item.$2}', () async {
      status = item.$1;
      code = item.$2;
      jar['qfr_frm_out'] = 'marked';
      final result = await open();
      expect(result.status, item.$3);
      expect(result.url.queryParameters, {'post': '17', 'signin': 'manual'});
      expect(seen.single.path, '/api/forum/sso-token');
      expect(seen.single.cookie, contains('qfr_frm_out=marked'));
      expect(jsonDecode(seen.single.body), {'remember': false});
    });
  }
  test('explicit unscoped logout requires a manual login', () async {
    jar['qfr_frm_out'] = '1';
    expect((await open()).status, ForumAccess.manualLogout);
    expect(seen, isEmpty);
  });
  test('an existing forum session skips the token request', () async {
    jar['qfr_frm'] = 'forum';
    user = 'alice';
    expect((await open()).status, ForumAccess.signedIn);
    expect(seen.single.cookie, 'qfr_frm=forum');
  });
  for (final route in ['/api/forum/me', '/api/forum/sso-token']) {
    test(
      'a stalled body on $route releases the page and permits a clean retry',
      () async {
        if (route.endsWith('/me')) jar['qfr_frm'] = 'forum';
        stall = route;
        final result = await open(
          timeout: const Duration(milliseconds: 350),
        ).timeout(const Duration(seconds: 2));
        expect(started.isCompleted, isTrue);
        expect(result.status, ForumAccess.unavailable);
        expect(result.url.queryParameters['signin'], 'manual');
        resume.complete();
        stall = null;
        expect((await open()).status, ForumAccess.exchange);
        expect(
          seen.where((r) => r.path.endsWith('/sso-token')).length,
          route.endsWith('/me') ? 1 : 2,
        );
      },
    );
    test('logout during $route discards the response', () async {
      if (route.endsWith('/me')) jar['qfr_frm'] = 'forum';
      stall = route;
      final pending = open();
      await started.future.timeout(const Duration(seconds: 2));
      current = false;
      resume.complete();
      expect((await pending).status, ForumAccess.cancelled);
      expect(seen, hasLength(1));
    });
  }
}
