import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/services/license_client.dart';

// Redirect production URL construction to real loopback HTTP without changing
// SvcUrls or product code. This does not test public TLS or a production account.
class _LoopbackClient implements HttpClient {
  _LoopbackClient(this.delegate, this.base);
  final HttpClient delegate;
  final Uri base;
  Uri local(Uri uri) => base.replace(path: uri.path, query: uri.query);
  @override
  Future<HttpClientRequest> getUrl(Uri url) => delegate.getUrl(local(url));
  @override
  Future<HttpClientRequest> postUrl(Uri url) => delegate.postUrl(local(url));
  @override
  set connectionTimeout(Duration? value) => delegate.connectionTimeout = value;
  @override
  void close({bool force = false}) => delegate.close(force: force);
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  late HttpServer server;
  late List<Map<String, Object?>> requests;
  int status = 200;
  String response = '';
  setUp(() async {
    requests = [];
    status = 200;
    response = jsonEncode({'ok': true, 'keyId': 'fixture-key', 'msg': '兑换成功'});
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((req) async {
      final body = await utf8.decoder.bind(req).join();
      requests.add({
        'path': req.uri.path,
        'cookie': req.headers.value('cookie'),
        'version': req.headers.value('x-qf-client-version'),
        'body': body.isEmpty ? null : jsonDecode(body),
      });
      req.response
        ..statusCode = status
        ..headers.contentType = ContentType.json
        ..write(response);
      await req.response.close();
    });
  });
  tearDown(() async {
    await server.close(force: true);
  });
  Future<T> locally<T>(Future<T> Function() body) {
    final client = HttpClient();
    return HttpOverrides.runZoned(
      body,
      createHttpClient: (_) =>
          _LoopbackClient(client, Uri.parse('http://127.0.0.1:${server.port}')),
    );
  }

  LicenseClient client({String? cookie = 'xid=fixture-session'}) =>
      LicenseClient(cookieProvider: () async => cookie, clientVersion: '3.0.0');

  test(
    'redeem sends trimmed code, mobile session cookie and client version',
    () async {
      final result = await locally(() => client().redeemKey('  FIXTURE-KEY  '));
      expect(result?.ok, isTrue);
      expect(requests.single['path'], '/license/api/redeem');
      expect(requests.single['body'], {'key': 'FIXTURE-KEY'});
      expect(requests.single['cookie'], 'xid=fixture-session');
      expect(requests.single['version'], '3.0.0');
    },
  );
  test('claim with explicit credentials sends no ambient cookie', () async {
    final result = await locally(
      () => client().claimKey(
        ' FIXTURE-KEY ',
        username: 'fixture-user',
        password: 'fixture-password',
      ),
    );
    expect(result?.ok, isTrue);
    expect(requests.single['path'], '/license/api/transfer/claim');
    expect(requests.single['cookie'], isNull);
    expect(requests.single['body'], {
      'username': 'fixture-user',
      'password': 'fixture-password',
      'key': 'FIXTURE-KEY',
    });
  });
  test(
    'missing session prevents an authenticated redeem network request',
    () async {
      expect(
        await locally(() => client(cookie: null).redeemKey('FIXTURE-KEY')),
        isNull,
      );
      expect(requests, isEmpty);
    },
  );
  test(
    'explicit 401 is distinguished from unavailable license service',
    () async {
      status = 401;
      response = '{"ok":false}';
      final expired = await locally(() => client().fetchLicenseMeResult());
      expect(expired.authDead, isTrue);
      expect(expired.me, isNull);
      status = 503;
      final unavailable = await locally(() => client().fetchLicenseMeResult());
      expect(unavailable.authDead, isFalse);
      expect(unavailable.me, isNull);
    },
  );
  test('bind request selects mobile slot and trims activation key', () async {
    final result = await locally(
      () => client().bindKey(' FIXTURE-KEY ', 'fixture-device-code'),
    );
    expect(result?.ok, isTrue);
    expect(requests.single['path'], '/license/api/bind');
    expect(requests.single['body'], {
      'key': 'FIXTURE-KEY',
      'deviceCode': 'fixture-device-code',
      'platform': 'mobile',
    });
  });
  test('HTTP 非成功不采信成功文案，保留明确的业务错误', () async {
    status = 503;
    expect(await locally(() => client().redeemKeyId('fixture')), isNull);
    expect(await locally(() => client().redeemKey('fixture')), isNull);
    expect(await locally(() => client().bindKey('fixture', 'device')), isNull);
    expect(await locally(() => client().claimKey('fixture')), isNull);
    status = 400;
    response = '{"ok":false,"code":"VALIDATION","msg":"缺少设备码。"}';
    final denied = await locally(() => client().bindKey('fixture', 'device'));
    expect(denied?.ok, isFalse);
    expect(denied?.msg, '缺少设备码。');
    status = 200;
    response = '{"ok":"true","msg":"兑换成功"}';
    expect(await locally(() => client().redeemKeyId('fixture')), isNull);
  });

  test('待兑换列表畸形不作空列表，重复或冲突记录不可操作', () async {
    for (final item in [
      null,
      {'keyId': 'a', 'canRedeem': 'true'},
      {'keyId': ' ', 'canRedeem': true},
      {'keyId': 'a', 'canRedeem': true, 'lifecycle': 'activated'},
    ]) {
      response = jsonEncode({
        'ok': true,
        'keys': [item],
      });
      expect(await locally(() => client().fetchMyKeys()), isNull);
    }
    final row = {
      'keyId': 'a',
      'canRedeem': true,
      'masked': 'A•••Z',
      'planName': '7 天套餐',
    };
    response = jsonEncode({
      'ok': true,
      'keys': [row, row],
    });
    expect(await locally(() => client().fetchMyKeys()), isNull);
    response = '{"ok":true,"keys":[]}';
    expect(await locally(() => client().fetchMyKeys()), isEmpty);
  });
}
