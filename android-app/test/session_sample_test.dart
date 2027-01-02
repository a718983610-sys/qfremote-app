import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/session_recovery.dart';

void main() {
  final start = DateTime.utc(2027, 1, 1);
  DateTime at(int minute) => start.add(Duration(minutes: minute));
  SessionSnapshot? capture(
    int minute,
    String id, {
    SessionSnapshot? previous,
    String? user = 'alice',
    String signature = 'sig',
    String? extra,
    int? expires,
    String? duplicate,
    String? remember,
  }) {
    return SessionSnapshot.capture(
      now: at(minute),
      account: user,
      previous: previous,
      cookies: [
        (name: 'xid', value: id, expires: expires),
        (name: 'xid.sig', value: signature, expires: null),
        if (extra != null) (name: 'other', value: extra, expires: null),
        if (duplicate != null) (name: 'xid', value: duplicate, expires: null),
        if (remember != null) (name: 'qfrem', value: remember, expires: null),
      ],
    );
  }

  test('15 minutes of successful heartbeats only write on real rotation', () {
    SessionSnapshot? snapshot;
    final writes = <int>[];
    for (var minute = 0; minute <= 15; minute++) {
      final result = capture(
        minute,
        minute < 3 ? 'first' : 'second',
        signature: minute == 2 ? '' : 'sig',
        previous: snapshot,
      );
      if (result != null && !identical(result, snapshot)) {
        writes.add(minute);
        snapshot = result;
      }
    }
    expect(writes, [0, 3]);
    expect(snapshot!.savedAt, at(3));
    final restored = SessionSnapshot.fromJson(snapshot.toJson())!;
    expect(restored.cookies['xid'], 'second');
    expect(restored.isFresh(at(1440), expectedAccount: 'alice'), isTrue);
    expect(
      restored.isFresh(at(3).add(kSessionLifetime), expectedAccount: 'alice'),
      isFalse,
    );
  });

  test(
    'partial, duplicate and cross-account samples cannot replace a session',
    () {
      final first = capture(0, 'one', extra: 'ignored')!;
      expect(first.cookies.keys, unorderedEquals(['xid', 'xid.sig']));
      expect(capture(1, '', previous: first), isNull);
      expect(capture(1, 'two', signature: '', previous: first), isNull);
      expect(capture(1, 'one', user: null, previous: first), isNull);
      expect(capture(1, 'one', user: 'bob', previous: first), isNull);
      expect(capture(1, 'one', duplicate: 'two', previous: first), isNull);
      expect(capture(1, 'one', duplicate: 'one', previous: first), same(first));
      expect(capture(1, 'one', expires: at(1).millisecondsSinceEpoch), isNull);
    },
  );

  test(
    'server expiry survives persistence and later longer browser values',
    () {
      final first = capture(0, 'one', expires: at(5).millisecondsSinceEpoch)!;
      final stored = SessionSnapshot.fromJson(first.toJson())!;
      final longer = capture(
        2,
        'one',
        previous: stored,
        signature: 'renewed',
        expires: at(12).millisecondsSinceEpoch,
      )!;
      expect(longer.expiresAt.isAtSameMomentAs(at(5)), isTrue);
      expect(longer.isFresh(at(5), expectedAccount: 'alice'), isFalse);
      final shorter = capture(
        3,
        'one',
        previous: longer,
        expires: at(4).millisecondsSinceEpoch,
      )!;
      expect(shorter.expiresAt.isAtSameMomentAs(at(4)), isTrue);
      expect(shorter.savedAt.isAtSameMomentAs(start), isTrue);
    },
  );

  test('changing optional cookie does not extend old login', () {
    final previous = capture(0, 'one')!;
    final changed = capture(14, 'one', previous: previous, remember: 'yes')!;
    expect(changed.cookies['qfrem'], 'yes');
    expect(changed.savedAt, start);
    expect(changed.expiresAt, start.add(kSessionLifetime));
  });
}
