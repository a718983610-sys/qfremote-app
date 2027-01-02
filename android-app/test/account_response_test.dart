import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/services/device_presence.dart';
import 'package:qfremote/services/license_client.dart';
import 'package:qfremote/services/points.dart';

class _Headers implements HttpHeaders {
  @override
  dynamic noSuchMethod(Invocation invocation) => null;
}

class _Reply extends Stream<List<int>> implements HttpClientResponse {
  @override
  final int statusCode;
  final String body;
  _Reply(this.statusCode, this.body);

  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => Stream.value(utf8.encode(body) as List<int>).listen(
    onData,
    onError: onError,
    onDone: onDone,
    cancelOnError: cancelOnError,
  );
  @override
  dynamic noSuchMethod(Invocation invocation) => null;
}

class _Request implements HttpClientRequest {
  final _Backend backend;
  _Request(this.backend);
  @override
  HttpHeaders get headers => _Headers();
  @override
  Future<HttpClientResponse> close() async {
    if (backend.broken) throw const SocketException('offline');
    return _Reply(backend.status, backend.body);
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => null;
}

class _Backend implements HttpClient {
  int status = 200;
  bool broken = false;
  String body = '{"ok":true,"points":20,"user":"alice","username":"alice"}';
  final paths = <String>[];
  @override
  Future<HttpClientRequest> getUrl(Uri url) async {
    paths.add(url.path);
    return _Request(this);
  }

  @override
  Future<HttpClientRequest> postUrl(Uri url) => getUrl(url);
  @override
  dynamic noSuchMethod(Invocation invocation) => null;
}

void main() {
  late _Backend backend;
  late ExtService ext;
  late LicenseClient license;
  Future<String?> cookie() async => 'xid=synthetic';
  void run(String name, Future<void> Function() exercise) {
    test(name, () async {
      backend = _Backend();
      ext = ExtService(cookieProvider: cookie);
      license = LicenseClient(cookieProvider: cookie);
      await HttpOverrides.runZoned(exercise, createHttpClient: (_) => backend);
    });
  }

  run(
    'ordinary account needs only the role endpoint and a 403 cannot expire a login',
    () async {
      backend.status = 403;
      expect(await ext.checkIsAdmin(), isFalse);
      expect(backend.paths, ['/admin/api/me']);
      expect((await ext.fetchMeResult()).authDead, isFalse);
      expect((await license.fetchLicenseMeResult()).authDead, isFalse);
      expect((await ext.heartbeatSignal())?.status, isNot(AuthStatus.authDead));
      backend.status = 200;
      expect(await ext.checkIsAdmin(), isTrue);
      backend.body = '<html>login page</html>';
      expect(await ext.checkIsAdmin(), isFalse);
    },
  );

  run(
    'a successful sign-in supersedes a 401 immediately, offline is separate',
    () async {
      backend.status = 401;
      expect((await ext.fetchMeResult()).authDead, isTrue);
      expect((await license.fetchLicenseMeResult()).authDead, isTrue);
      expect((await ext.heartbeatSignal())?.status, AuthStatus.authDead);
      backend.status = 200;
      final me = await ext.fetchMeResult();
      final plan = await license.fetchLicenseMeResult();
      expect(me.info?.points, 20);
      expect(me.authDead, isFalse);
      expect(plan.me, isNotNull);
      expect(plan.authDead, isFalse);
      backend.broken = true;
      expect((await ext.fetchMeResult()).authDead, isFalse);
      expect((await license.fetchLicenseMeResult()).authDead, isFalse);
      expect(await verifySnapshotAlive('xid=test'), SnapshotCheck.unreachable);
    },
  );

  run(
    'account restrictions must not erase a snapshot or trigger credential recovery',
    () async {
      final presence = DevicePresenceClient(cookieProvider: cookie);
      backend.status = 401;
      expect(await verifySnapshotAlive('xid=test'), SnapshotCheck.authDead);
      await expectLater(
        presence.fetchPresence('pc-a'),
        throwsA(isA<AuthExpiredException>()),
      );
      backend.status = 403;
      expect((await verifySnapshotAlive('xid=test')).name, 'accessDenied');
      await expectLater(
        presence.fetchPresence('pc-a'),
        throwsA(isNot(isA<AuthExpiredException>())),
      );
      backend.status = 200;
      expect(await verifySnapshotAlive('xid=test'), SnapshotCheck.alive);
      backend.body = '<html>redirect</html>';
      expect(await verifySnapshotAlive('xid=test'), SnapshotCheck.unreachable);
    },
  );

  run(
    'cookie lookup shares the total presence deadline and cannot dispatch afterwards',
    () async {
      final cookies = Completer<String?>();
      final client = DevicePresenceClient(
        cookieProvider: () => cookies.future,
        timeout: const Duration(milliseconds: 40),
      );
      final pending = client.fetchPresence('pc-a');
      try {
        expect(
          await pending.timeout(const Duration(milliseconds: 800)),
          isNull,
        );
      } finally {
        cookies.complete('xid=late');
      }
      await Future<void>.delayed(const Duration(milliseconds: 10));
      expect(backend.paths, isEmpty);
    },
  );
}
