import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/data/services/api_client.dart';
import 'package:qfremote/data/services/device_list_fetcher.dart';

// QFR-300: real HTTP client + device fetcher. All traffic stays on loopback.
void main() {
  late HttpServer server;
  late QfApiClient api;
  late DeviceListFetcher fetcher;
  late List<Map<String, Object?>> requests;
  Object? devices;
  int statsStatus = 200;
  int logoutCalls = 0;
  late Map<String, Map<String, Object?>> resolutions;
  setUp(() async {
    requests = [];
    devices = [
      {'name': '本机 A & B', 'online': true, 'os': 'Windows', 'group': '家庭'},
    ];
    resolutions = {
      '本机 A & B': {'ok': true, 'nodeid': 'fixture-node-1', 'online': true},
    };
    statsStatus = 200;
    logoutCalls = 0;
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((req) async {
      requests.add({
        'path': req.uri.path,
        'name': req.uri.queryParameters['name'],
        'cookie': req.headers.value('cookie'),
      });
      req.response.headers.contentType = ContentType.json;
      if (req.uri.path == '/home/api/stats') {
        req.response.statusCode = statsStatus;
        req.response.write(
          jsonEncode({'ok': statsStatus == 200, 'devices': devices}),
        );
      } else {
        final result = resolutions[req.uri.queryParameters['name']];
        req.response.statusCode = result == null ? 503 : 200;
        req.response.write(jsonEncode(result ?? {'ok': false}));
      }
      await req.response.close();
    });
    api = QfApiClient(
      baseUrl: 'http://127.0.0.1:${server.port}',
      onUnauthorized: () async {
        logoutCalls++;
      },
    );
    fetcher = DeviceListFetcher(
      apiClient: api,
      cookieProvider: () async => 'xid=fixture-session',
    );
  });
  tearDown(() async {
    api.dispose();
    await server.close(force: true);
  });

  test(
    'device stats and encoded name resolution use the same authenticated session',
    () async {
      final result = await fetcher.fetchDevices();
      expect(result.single.nodeId, 'fixture-node-1');
      expect(result.single.groupName, '家庭');
      expect(requests.map((r) => r['path']), [
        '/home/api/stats',
        '/api/device/resolve',
      ]);
      expect(requests.last['name'], '本机 A & B');
      expect(
        requests.every((r) => r['cookie'] == 'xid=fixture-session'),
        isTrue,
      );
    },
  );
  test(
    'explicit empty device snapshot remains distinguishable from failed snapshot',
    () async {
      devices = [];
      expect(await fetcher.fetchDevices(), isEmpty);
      expect(requests, hasLength(1));
      devices = null;
      await expectLater(
        fetcher.fetchDevices(),
        throwsA(isA<DeviceListFetchException>()),
      );
    },
  );
  test(
    'authorization expiry during stats triggers logout and never becomes an empty list',
    () async {
      statsStatus = 401;
      await expectLater(
        fetcher.fetchDevices(),
        throwsA(isA<UnauthorizedException>()),
      );
      await Future<void>.delayed(Duration.zero);
      expect(logoutCalls, 1);
      expect(requests, hasLength(1));
    },
  );
  test('offline device with resolved id stays in device list', () async {
    devices = [
      {'name': '离线电脑', 'online': false},
    ];
    resolutions = {
      '离线电脑': {'ok': false, 'code': 'OFFLINE', 'nodeid': 'fixture-offline'},
    };
    final result = await fetcher.fetchDevices();
    expect(result.single.nodeId, 'fixture-offline');
    expect(result.single.online, isFalse);
  });
  test(
    'failure to resolve one name does not discard another valid device',
    () async {
      devices = [
        {'name': '本机 A & B', 'online': true},
        {'name': '暂不可解析', 'online': false},
      ];
      final result = await fetcher.fetchDevices();
      expect(result, hasLength(1));
      expect(result.single.nodeId, 'fixture-node-1');
      expect(requests, hasLength(3));
    },
  );
  test(
    'duplicate names resolve once and same node id cannot produce duplicate rows',
    () async {
      devices = [
        {'name': '本机 A & B', 'online': true},
        {'name': '本机 A & B', 'online': true},
      ];
      expect(await fetcher.fetchDevices(), hasLength(1));
      expect(
        requests.where((r) => r['path'] == '/api/device/resolve'),
        hasLength(1),
      );
    },
  );
  test('精确设备快照只读一次；旧、缺、非布尔新鲜度不能标在线', () async {
    devices = [
      {'name': '甲', 'nodeid': 'a', 'online': true, 'stale': false},
      {'name': '甲', 'nodeid': 'b', 'online': true, 'stale': true},
      {'name': '丙', 'nodeid': 'c', 'online': true},
      {'name': '丁', 'nodeid': 'd', 'online': true, 'stale': 0},
      {'name': '戊', 'nodeid': 'e', 'online': false, 'stale': false},
    ];
    final rows = await fetcher.fetchDevices() as DeviceInventory;
    expect(rows.complete, isTrue);
    expect(rows, hasLength(5));
    expect(rows.confirmedIds, {'a', 'e'});
    expect(requests.single['path'], '/home/api/stats');
    expect(requests.single['cookie'], 'xid=fixture-session');
  });

  test('旧版无标识时仅可查阅，不把按名解析当作状态证明和删除依据', () async {
    final rows = await fetcher.fetchDevices() as DeviceInventory;
    expect(rows.single.name, '本机 A & B');
    expect(rows.confirmedIds, isEmpty);
    expect(rows.complete, isFalse);
    devices = [];
    final empty = await fetcher.fetchDevices() as DeviceInventory;
    expect(empty.complete, isTrue);
    expect(empty, isEmpty);
  });
}
