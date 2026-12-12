import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:qfremote/app/background/visible_session_feedback.dart';
import 'package:qfremote/app/device_account_binding.dart';
import 'package:qfremote/app/services.dart';
import 'package:qfremote/data/db/app_database.dart';
import 'package:qfremote/data/repositories/device_repository.dart';
import 'package:qfremote/data/services/api_client.dart';
import 'package:qfremote/data/services/device_list_fetcher.dart';

class _Source implements DeviceListSource {
  Future<List<DeviceInfo>> value = Future.value([]);
  @override
  Future<List<DeviceInfo>> fetchDevices() => value;
}

class _Api extends QfApiClient {
  _Api() : super(baseUrl: 'https://example.invalid');
  List<Object?> rows = [];
  List<String> seen = [];
  String owner = 'A';
  @override
  Future<Map<String, Object?>> getJson(
    String path, {
    Map<String, String>? headers,
    Duration timeout = const Duration(seconds: 10),
  }) async {
    seen.add(headers?['Cookie'] ?? '');
    if (path == '/home/api/stats') {
      return {'ok': true, 'user': owner, 'devices': rows};
    }
    if (Uri.parse(path).queryParameters['name'] == 'K') {
      return {'ok': true, 'nodeid': 'K'};
    }
    if (Uri.parse(path).queryParameters['name'] == 'invalid') {
      return {'ok': false, 'code': 'TIMEOUT', 'nodeid': 'stale-response'};
    }
    return {'ok': false, 'code': 'NOT_FOUND'};
  }
}

void main() {
  driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
  test(
    'account paths are distinct, stable, not raw names and no unowned fallback',
    () {
      expect(
        QfDatabase.fileForOwner('A'),
        matches(RegExp(r'^devices-[a-f0-9]{64}\.db$')),
      );
      expect(QfDatabase.fileForOwner('A'), isNot(QfDatabase.fileForOwner('B')));
      expect(QfDatabase.fileForOwner('A'), QfDatabase.fileForOwner('A'));
      expect(() => QfDatabase.fileForOwner(' '), throwsArgumentError);
    },
  );
  test(
    'switch invalidates visible A immediately; late A refresh cannot write B',
    () async {
      final src = <String, _Source>{};
      final stores = <String, Services>{};
      final scope = DeviceAccountBinding(
        open: (o) async => stores[o] = Services.memory(),
        source: (_, o) => src[o] = _Source(),
        changed: () {},
      );
      await scope.bind('A');
      final a = scope.view!;
      src['A']!.value = Future.value([
        const DeviceInfo(nodeId: 'a', name: 'A only'),
      ]);
      await a.refresh();
      expect(a.devices.single.name, 'A only');
      final pending = Completer<List<DeviceInfo>>();
      src['A']!.value = pending.future;
      final fetching = a.refresh();
      final opening = scope.bind('B');
      expect(a.devices, isEmpty);
      expect(scope.view, isNull);
      await opening;
      final b = scope.view!;
      src['B']!.value = Future.value([
        const DeviceInfo(nodeId: 'b', name: 'B only'),
      ]);
      await b.refresh();
      pending.complete([const DeviceInfo(nodeId: 'late', name: 'old')]);
      await fetching;
      expect(b.devices.map((e) => e.nodeId), ['b']);
      await a.rename('b', 'ignored');
      expect((await stores['B']!.db.allDevices()).single.name, 'B only');
      await scope.detach(erase: true);
      expect(scope.view, isNull);
    },
  );
  test(
    'failed identity does not create a view or fall back to a different owner',
    () async {
      final scope = DeviceAccountBinding(
        open: (o) async => throw StateError('unavailable'),
        source: (_, o) => _Source(),
        changed: () {},
      );
      await expectLater(scope.bind('B'), throwsStateError);
      expect(scope.view, isNull);
      await scope.bind('');
      expect(scope.view, isNull);
      await scope.detach();
    },
  );
  test(
    'partial snapshot upserts good rows, does not prune; verified empty prunes only clean rows',
    () async {
      final s = Services.memory();
      final api = _Api();
      var n = 0, stale = 0;
      final fetch = DeviceListFetcher(
        apiClient: api,
        cookieProvider: () async => 'synthetic-${++n}',
        expectedOwner: 'A',
        onOwnerLost: () => stale++,
      );
      final vm = s.deviceListViewModel(fetcher: fetch);
      await s.deviceRepository.refreshFromServer([
        const DeviceInfo(nodeId: 'old', name: 'known'),
        const DeviceInfo(nodeId: 'dirty', name: 'old name'),
      ]);
      await s.deviceRepository.rename('dirty', 'retained');
      api.rows = [
        {'name': 'K'},
        {'name': 'unavailable'},
        null,
      ];
      await vm.refresh();
      expect(vm.devices.map((d) => d.nodeId).toSet(), {'K', 'old', 'dirty'});
      expect(api.seen.toSet(), {'synthetic-1'});
      api.rows = [
        {'name': 'unavailable'},
      ];
      await vm.refresh();
      expect(vm.devices.length, 3);
      api.rows = [
        {'name': 'K'},
        {'name': 'K'},
      ];
      await vm.refresh();
      expect(vm.devices.length, 3);
      api.rows = [{'name': 'invalid'}];
      await vm.refresh();
      expect(vm.devices.map((d) => d.nodeId).toSet(), {'K', 'old', 'dirty'});
      api.owner = 'B';
      api.rows = [];
      await vm.refresh();
      expect(stale, 1);
      expect(vm.devices.length, 3);
      api.owner = 'A';
      await vm.refresh();
      expect(vm.devices.map((d) => d.nodeId), ['dirty']);
      vm.dispose();
      api.dispose();
      await s.dispose();
    },
  );
  test(
    'keep-awake off does not stop visible notice; end stops it even if screen stayed off',
    () async {
      final events = <String>[];
      final f = VisibleSessionFeedback(
        screen: (v) async => events.add('screen:$v'),
        permission: () async => true,
        startNotice: () async => events.add('notice:on'),
        stopNotice: () async => events.add('notice:off'),
      );
      await f.enter(false);
      expect(events, ['notice:on']);
      f.setScreenPreference(true);
      f.setScreenPreference(false);
      await f.enter(false);
      await f.end();
      await f.end();
      expect(events, [
        'notice:on',
        'screen:true',
        'screen:false',
        'notice:off',
      ]);
    },
  );
  test(
    'F-06: backgrounding keeps session notice, only end stops it; resume restores screen',
    () async {
      final events = <String>[];
      final f = VisibleSessionFeedback(
        screen: (v) async => events.add('screen:$v'),
        permission: () async => true,
        startNotice: () async => events.add('notice:on'),
        stopNotice: () async => events.add('notice:off'),
      );
      await f.enter(true);
      expect(events, ['screen:true', 'notice:on']);
      expect(f.active, isTrue);
      expect(f.noticeActive, isTrue);

      f.noteBackgrounded();
      expect(events, ['screen:true', 'notice:on', 'screen:false'],
          reason: '切后台只灭常亮，不停前台服务');
      expect(f.active, isTrue);
      expect(f.noticeActive, isTrue);

      await f.noteResumed();
      expect(events.last, 'screen:true', reason: '回前台恢复常亮');
      expect(events.where((e) => e == 'notice:on'), hasLength(1),
          reason: '服务一直在跑，不重复起');

      await f.end();
      expect(events.last, 'notice:off', reason: '会话真结束才停服务');
      expect(f.active, isFalse);
      expect(f.noticeActive, isFalse);
    },
  );
  test(
    'F-06: notice blocked by backgrounding is started on resume, not in background',
    () async {
      final events = <String>[];
      var granted = false;
      final f = VisibleSessionFeedback(
        screen: (v) async {},
        permission: () async => granted,
        startNotice: () async => events.add('notice:on'),
        stopNotice: () async => events.add('notice:off'),
      );
      await f.enter(false);
      expect(events, isEmpty);
      f.noteBackgrounded();
      granted = true;
      await f.noteResumed();
      expect(events, ['notice:on'], reason: '回前台补起没起成的前台服务');
      await f.end();
      expect(events, ['notice:on', 'notice:off']);
    },
  );
  test('denied or late permission never starts an invisible service', () async {
    final events = <String>[];
    final allow = Completer<bool>();
    final f = VisibleSessionFeedback(
      screen: (v) async {},
      permission: () => allow.future,
      startNotice: () async => events.add('start'),
      stopNotice: () async => events.add('stop'),
    );
    final entering = f.enter(false);
    await f.end();
    allow.complete(true);
    await entering;
    expect(events, isEmpty);
    final denied = VisibleSessionFeedback(
      screen: (v) async {},
      permission: () async => false,
      startNotice: () async => events.add('start'),
      stopNotice: () async => events.add('stop'),
    );
    await denied.enter(false);
    await denied.end();
    expect(events, isEmpty);
  });
}
