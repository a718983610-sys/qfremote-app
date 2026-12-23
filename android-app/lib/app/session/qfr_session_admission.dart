/// Same rule as server/product-session/session-admission.cjs.
///
/// Within [cap], every live session stays. One login past the cap drops
/// only the oldest other session. The incoming id is never dropped.
/// A list that is already far over the cap loses one oldest row, not the
/// rest. This does not delete device bindings.
library;

class QfrLiveSession {
  const QfrLiveSession({required this.id, required this.startedAt});

  final String id;
  final int startedAt;
}

class QfrSessionAdmission {
  const QfrSessionAdmission({required this.kept, required this.evicted});

  final List<QfrLiveSession> kept;
  final QfrLiveSession? evicted;

  int get evictedCount => evicted == null ? 0 : 1;
}

QfrSessionAdmission admitSession(
  List<QfrLiveSession> live,
  QfrLiveSession incoming, {
  required int cap,
}) {
  if (cap < 1) {
    throw ArgumentError.value(cap, 'cap', 'cap must be at least 1');
  }
  if (incoming.id.isEmpty) {
    throw ArgumentError.value(incoming.id, 'incoming.id', 'id required');
  }
  final others = live.where((row) => row.id != incoming.id).toList()
    ..sort((a, b) {
      final byTime = a.startedAt.compareTo(b.startedAt);
      return byTime != 0 ? byTime : a.id.compareTo(b.id);
    });
  QfrLiveSession? evicted;
  if (others.length >= cap) {
    evicted = others.removeAt(0);
  }
  return QfrSessionAdmission(
    kept: List<QfrLiveSession>.unmodifiable(<QfrLiveSession>[
      ...others,
      incoming,
    ]),
    evicted: evicted,
  );
}
