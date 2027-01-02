import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/data/services/request_budget.dart';
import 'package:qfremote/data/services/api_client.dart';
import 'package:qfremote/data/services/device_list_fetcher.dart';

void main() {
  late HttpServer server;
  late QfApiClient api;
  var owner = 1;
  late Completer<void> received;
  var signOuts = 0;
  var requests = 0;
  const wait = Duration(milliseconds: 235);
  const budget = Duration(milliseconds: 360);

  setUp(() async {
    signOuts = 0;
    requests = 0;
    received = Completer<void>();
    owner = 1;
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((req) async {
      requests++;
      if (!received.isCompleted) received.complete();
      try {
        await req.drain<void>();
        await Future<void>.delayed(wait);
        req.response.bufferOutput = false;
        if (req.uri.path == '/body') {
          req.response.statusCode = 401;
          req.response.write('{');
          await req.response.flush();
          await Future<void>.delayed(wait);
          req.response.write('"ok":false}');
        } else if (req.uri.path == '/home/api/stats') {
          req.response.write('{"ok":true,"devices":[{"name":"fixture"}]}');
        } else {
          req.response.write('{"ok":true,"nodeid":"fixture","online":true}');
        }
        await req.response.close();
      } on IOException {
        // Timed out requests may already have gone away.
      }
    });
    api = QfApiClient(
      baseUrl: 'http://127.0.0.1:${server.port}',
      authGeneration: () => owner,
      onUnauthorized: () async {
        signOuts++;
      },
    );
  });
  tearDown(() async {
    api.dispose();
    await server.close(force: true);
  });

  for (final method in ['GET', 'POST']) {
    test('$method uses one deadline across response headers and body', () async {
      final watch = Stopwatch()..start();
      final future = method == 'GET'
          ? api.getJson('/body', timeout: budget)
          : api.postJson('/body', const {}, timeout: budget);
      await expectLater(future, throwsA(isA<TimeoutException>()));
      debugPrint(
        '$method total ${watch.elapsedMilliseconds}ms for ${budget.inMilliseconds}ms budget',
      );
      await Future<void>.delayed(wait);
      expect(signOuts, 0);
    });
  }
  for (final path in ['/body', '/ok']) {
    for (final method in ['GET', 'POST']) {
      test('account changed while $method $path was pending', () async {
        final request = method == 'GET'
            ? api.getJson(path)
            : api.postJson(path, const {});
        final done = expectLater(request, throwsA(isA<RequestSuperseded>()));
        await received.future;
        owner++;
        await done;
        expect(signOuts, 0);
        expect(requests, 1);
      });
    }
  }
  test(
    'the old device list cannot issue a name lookup for a new account',
    () async {
      final fetcher = DeviceListFetcher(
        apiClient: api,
        cookieProvider: () async => null,
        isCurrent: () => owner == 1,
      );
      final done = expectLater(
        fetcher.fetchDevices(),
        throwsA(isA<RequestSuperseded>()),
      );
      await received.future;
      owner++;
      await done;
      expect(requests, 1);
      expect(signOuts, 0);
    },
  );
  test('account switch during cookie lookup sends nothing', () async {
    final cookie = Completer<String?>();
    final fetcher = DeviceListFetcher(
      apiClient: api,
      cookieProvider: () => cookie.future,
      isCurrent: () => owner == 1,
    );
    final done = expectLater(
      fetcher.fetchDevices(),
      throwsA(isA<RequestSuperseded>()),
    );
    owner++;
    cookie.complete(null);
    await done;
    expect(requests, 0);
  });
  test('inventory and name lookup share one budget', () async {
    final fetcher = DeviceListFetcher(
      apiClient: api,
      cookieProvider: () async => null,
      timeout: budget,
    );
    final watch = Stopwatch()..start();
    await expectLater(fetcher.fetchDevices(), throwsA(isA<TimeoutException>()));
    debugPrint(
      'inventory total ${watch.elapsedMilliseconds}ms for ${budget.inMilliseconds}ms budget',
    );
    expect(requests, 2);
  });
  test('slow cookie lookup cannot dispatch an overdue request', () async {
    final fetcher = DeviceListFetcher(
      apiClient: api,
      cookieProvider: () async {
        await Future<void>.delayed(wait);
        return null;
      },
      timeout: const Duration(milliseconds: 60),
    );
    await expectLater(fetcher.fetchDevices(), throwsA(isA<TimeoutException>()));
    await Future<void>.delayed(wait);
    expect(requests, 0);
  });
}
