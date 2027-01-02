import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/auth_lifetime.dart';
import 'package:qfremote/core/session_recovery.dart';
import 'package:qfremote/services/credential_store.dart';

const _marker = 'qf_manual_logout';
const _password = 'qf_saved_creds';
const _snapshot = 'qf_session_snapshot';

class _Faults extends MemorySecureKvStore {
  String? failDelete, failRead, failWrite;
  Completer<void>? stall;
  final events = <String>[];
  @override
  Future<void> delete(String key) async {
    events.add('delete $key');
    if (failDelete == key) throw StateError('delete');
    if (key == _password && stall != null) await stall!.future;
    await super.delete(key);
  }

  @override
  Future<void> write(String key, String value) async {
    events.add('write $key');
    if (failWrite == key) throw StateError('write');
    await super.write(key, value);
  }

  @override
  Future<String?> read(String key) async {
    events.add('read $key');
    if (failRead == key) throw StateError('read');
    return super.read(key);
  }
}

SessionSnapshot _snap(String user) => SessionSnapshot(
  cookies: {'xid': 'test-cookie'},
  accountId: user,
  savedAt: DateTime.utc(2027),
);

void main() {
  test('serial writes report the real failure and continue in order', () async {
    final operations = AuthOperations();
    final events = <String>[];
    final run = operations.run<void>(() async {
      events.add('one');
      throw StateError('disk full');
    });
    final next = operations.run(() async => events.add('two'));
    await expectLater(run, throwsStateError);
    await next;
    expect(events, ['one', 'two']);
  });

  test('page, expiry, menu and reentrant callers share one cleanup', () async {
    final logout = LogoutTask();
    var count = 0;
    final end = Completer<void>();
    late Future<void> second;
    final first = logout.run(() {
      count++;
      second = logout.run(() async => count++);
      return end.future;
    });
    expect(logout.busy, isTrue);
    expect(logout.signedIn, throwsStateError);
    expect(second, same(first));
    expect(logout.run(() async => count++), same(first));
    end.complete();
    await first;
    expect(logout.busy, isFalse);
    await logout.run(() async => count++);
    expect(count, 1);
    logout.signedIn();
    await logout.run(() async => count++);
    expect(count, 2);
  });

  test('a failed cleanup can be retried', () async {
    final logout = LogoutTask();
    await expectLater(
      logout.run(() => throw StateError('fault')),
      throwsStateError,
    );
    expect(logout.busy, isFalse);
    expect(logout.started, isFalse);
    await logout.run(() async {});
    expect(logout.started, isTrue);
  });

  late _Faults kv;
  late CredentialStore store;
  setUp(() async {
    kv = _Faults();
    store = CredentialStore(kv);
    await store.saveCredentials('first', 'a');
    await store.saveSession(_snap('first'));
    kv.events.clear();
  });

  for (final enabled in [0, 1, 2, 3, 4]) {
    test('restore reads only data covered by preferences $enabled', () async {
      final result = await store.restore(
        rememberPassword: enabled & 1 != 0 || enabled == 4,
        rememberDevice: enabled & 2 != 0 || enabled == 4,
        blocked: enabled == 4,
        account: 'first',
      );
      expect(result.clean, isTrue);
      expect(result.credentials != null, enabled & 1 != 0);
      expect(result.session != null, enabled & 2 != 0);
      expect(kv.events.contains('read $_password'), enabled & 1 != 0);
      expect(kv.events.contains('read $_snapshot'), enabled & 2 != 0);
    });
  }

  test(
    'another account cannot reuse the previous password or session',
    () async {
      final data = await store.restore(
        rememberDevice: true,
        rememberPassword: true,
        blocked: false,
        account: 'second',
      );
      expect(data.credentials, isNull);
      expect(data.session, isNull);
    },
  );

  test('failure to read logout marker never reads login material', () async {
    kv.failRead = _marker;
    await expectLater(
      store.restore(
        rememberDevice: true,
        rememberPassword: true,
        blocked: false,
      ),
      throwsStateError,
    );
    expect(kv.events, ['read $_marker']);
    kv.failRead = null;
    expect((await store.loadCredentials())?.username, 'first');
  });

  test(
    'a new cookie does not re-enable a password left by a failed delete',
    () async {
      kv.failDelete = _password;
      expect(await store.clearAll(), isFalse);
      expect(kv.events.first, 'write $_marker');
      expect(kv.events.where((e) => e == 'delete $_password'), hasLength(3));
      store = CredentialStore(kv);
      await store.saveSession(_snap('second'));
      expect((await store.loadSession())?.accountId, 'second');
      expect(await store.loadCredentials(), isNull);
      kv.failDelete = null;
      expect(await store.clearCredentials(), isTrue);
      expect(kv.map.keys, [_snapshot]);
    },
  );

  test(
    'a new password does not re-enable an old session left by a failed delete',
    () async {
      kv.failDelete = _snapshot;
      expect(await store.clearAll(), isFalse);
      await store.saveCredentials('second', 'b');
      store = CredentialStore(kv);
      expect(await store.loadSession(), isNull);
      expect((await store.loadCredentials())?.username, 'second');
      kv.failDelete = null;
      expect(await store.clearSession(), isTrue);
      expect(kv.map.keys, [_password]);
    },
  );

  test(
    'turning off remember password survives a failed deletion and restart',
    () async {
      kv.failDelete = _password;
      expect(await store.clearCredentials(), isFalse);
      store = CredentialStore(kv);
      expect(await store.loadCredentials(), isNull);
      expect((await store.loadSession())?.accountId, 'first');
      kv.failDelete = null;
      await store.saveCredentials('second', 'b');
      expect((await store.loadCredentials())?.username, 'second');
    },
  );

  test(
    'failed marker write is reported and does not skip data deletion',
    () async {
      kv.failWrite = _marker;
      expect(await store.clearAll(), isFalse);
      expect(kv.map, isEmpty);
    },
  );

  test(
    'a failed save leaves the logout marker and allows a later successful save',
    () async {
      await store.clearAll();
      kv.failWrite = _password;
      await expectLater(store.saveCredentials('second', 'b'), throwsStateError);
      expect(kv.map.keys, [_marker]);
      kv.failWrite = null;
      await store.saveCredentials('second', 'c');
      expect((await store.loadCredentials())?.password, 'c');
    },
  );

  test('delayed logout cleanup cannot erase a newer login', () async {
    kv.stall = Completer<void>();
    final logout = store.clearAll();
    final login = store.saveCredentials('second', 'b');
    await Future<void>.delayed(Duration.zero);
    expect(kv.events, isNot(contains('write $_password')));
    kv.stall!.complete();
    expect(await logout, isTrue);
    await login;
    expect((await store.loadCredentials())?.username, 'second');
    expect(kv.map.keys, [_password]);
  });
}
