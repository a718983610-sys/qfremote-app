import 'dart:async';

import 'qf_native_product_contract.dart';
import 'qf_native_touch5.dart';

/// Production [QfrTouchRevocationPort] candidate (round6, isolated).
///
/// The wire calls go through an injected [QfrTouchTransport]: the signed
/// native-gateway request executor owned by the authenticated session
/// adapter (same ticket + P-256 proof channel as QfrSoftwareNativePort).
/// This file deliberately does not open its own HTTP client, invent a
/// bearer token, or read cookies/preferences: without a transport supplied
/// by trusted composition there is no touch surface at all.
///
/// Wire contract (candidate/server/touch5-route.cjs):
///   begin  {action}            -> {ok:true, id, action}
///   finish {id, action, payload}
///                              -> {ok:true, receipt:{account, device,
///                                   session, revision, id, action,
///                                   applied, editable, text}}
///   status {}                  -> {ok:true, revoked, permits:[...]}
///
/// Scope echo: the server binding uses account/device/session/revision
/// strings, while [QfrTouchScope] carries the local account object plus
/// generation/binding/access ints. The registration therefore pins the
/// expected server session/revision strings, and finish() only builds the
/// local receipt scope after the server echo matches device/session/
/// revision exactly. A mismatched echo throws and the gate reports
/// "host not confirmed" -- never a locally fabricated applied=true.
typedef QfrTouchTransport = Future<Map<String, dynamic>> Function(
  String op,
  Map<String, Object?> body,
);

final _uuid = RegExp(r'^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$');
const _scopes = {'input', 'clipboard:read-host', 'clipboard:write-host'};

/// One live, independently authorized control session, registered by the
/// authenticated session adapter after host consent is granted server-side.
/// [grantedScopes] is the consent snapshot; [expiresAt] bounds it locally
/// (server re-checks on every begin/finish regardless).
final class QfrTouchSessionRegistration {
  const QfrTouchSessionRegistration({
    required this.account,
    required this.generation,
    required this.device,
    required this.binding,
    required this.access,
    required this.session,
    required this.revision,
    required this.grantedScopes,
    required this.expiresAt,
    required this.transport,
  });

  final Object account;
  final int generation;
  final String device;
  final int binding;
  final int access;

  /// Server session id (also QfrTouchScope.session, 1..256 chars).
  final String session;

  /// Server binding revision string echoed in receipts.
  final String revision;
  final Set<String> grantedScopes;
  final DateTime expiresAt;
  final QfrTouchTransport transport;

  bool get valid =>
      session.isNotEmpty &&
      session.length <= 256 &&
      revision.isNotEmpty &&
      revision.length <= 256 &&
      grantedScopes.isNotEmpty &&
      grantedScopes.every(_scopes.contains) &&
      expiresAt.isAfter(DateTime.now());

  QfrTouchScope get scope => (
        account: account,
        generation: generation,
        device: device,
        binding: binding,
        access: access,
        session: session,
      );
}

/// Registry consulted by the composition's bindTouch closure. Empty by
/// default: until the authenticated adapter registers a consented session,
/// bind() returns null and the native page stays read-only (fail-closed,
/// exactly today's behaviour). Registration is process-local only.
final class QfrTouchSessionRegistry {
  QfrTouchSessionRegistration? _current;

  /// Registers [registration], replacing any previous one. Returns an
  /// unregister function that only clears its own registration.
  void Function() register(QfrTouchSessionRegistration registration) {
    _current = registration;
    return () {
      if (identical(_current, registration)) _current = null;
    };
  }

  void clear() => _current = null;

  /// bindTouch implementation: exact scope match against the open request,
  /// mirroring the checks in product_native_page._composeTouch.
  ({QfrTouchScope scope, QfrTouchPort port})? bind(QfrNativeOpen open) {
    final reg = _current;
    if (reg == null || !reg.valid) return null;
    if (!identical(reg.account, open.login.account) ||
        reg.generation != open.login.generation ||
        reg.device != open.device.id ||
        reg.binding != open.device.binding ||
        reg.access != open.device.access) {
      return null;
    }
    return (scope: reg.scope, port: QfrHttpTouchPort(reg));
  }
}

final class QfrHttpTouchPort implements QfrTouchRevocationPort {
  QfrHttpTouchPort(this._reg);

  final QfrTouchSessionRegistration _reg;
  bool _revoked = false;

  bool _sameScope(QfrTouchScope scope) =>
      identical(scope.account, _reg.account) &&
      scope.generation == _reg.generation &&
      scope.device == _reg.device &&
      scope.binding == _reg.binding &&
      scope.access == _reg.access &&
      scope.session == _reg.session;

  @override
  bool permits(String permission, QfrTouchScope scope) =>
      !_revoked &&
      _scopes.contains(permission) &&
      _reg.grantedScopes.contains(permission) &&
      _reg.expiresAt.isAfter(DateTime.now()) &&
      _sameScope(scope);

  @override
  Future<String> begin(QfrTouchAction action, QfrTouchScope scope) async {
    if (!permits(_permissionFor(action), scope)) {
      throw const FormatException('Touch not permitted');
    }
    final row = await _reg.transport('begin', {'action': action.name});
    final id = row['id'];
    if (row['ok'] != true ||
        row['action'] != action.name ||
        id is! String ||
        !_uuid.hasMatch(id)) {
      throw const FormatException('Touch begin rejected');
    }
    return id;
  }

  @override
  Future<QfrTouchReceipt> finish(
    String id,
    QfrTouchAction action,
    QfrTouchScope scope,
    Map<String, Object> payload,
  ) async {
    if (!_sameScope(scope)) {
      throw const FormatException('Touch scope mismatch');
    }
    final row = await _reg.transport('finish', {
      'id': id,
      'action': action.name,
      'payload': payload,
    });
    final receipt = row['receipt'];
    if (row['ok'] != true || receipt is! Map<String, dynamic>) {
      throw const FormatException('Touch finish rejected');
    }
    final applied = receipt['applied'];
    final editable = receipt['editable'];
    final text = receipt['text'];
    if (receipt['id'] != id ||
        receipt['action'] != action.name ||
        receipt['device'] != _reg.device ||
        receipt['session'] != _reg.session ||
        receipt['revision'] != _reg.revision ||
        applied is! bool ||
        editable is! bool ||
        (text != null && text is! String) ||
        (action != QfrTouchAction.copy && text != null)) {
      throw const FormatException('Touch receipt mismatch');
    }
    return (
      scope: scope,
      id: id,
      action: action,
      applied: applied,
      editable: editable,
      text: text as String?,
    );
  }

  /// Revocation watch: polls the status op once a second. Explicit
  /// revoked=true, an empty permit set, or two consecutive transport
  /// failures retire the surface (fail-closed); a single transient
  /// failure does not. Returns null for a foreign scope so
  /// _composeTouch hides the surface instead of showing an unwatched one.
  @override
  void Function()? watchRevocation(
    QfrTouchScope scope,
    void Function(QfrTouchScope) listener,
  ) {
    if (!_sameScope(scope) || _revoked) return null;
    var failures = 0;
    var live = true;
    late final Timer timer;
    void retire() {
      if (!live) return;
      live = false;
      _revoked = true;
      timer.cancel();
      listener(scope);
    }

    timer = Timer.periodic(const Duration(seconds: 1), (_) async {
      if (!live) return;
      try {
        final row = await _reg.transport('status', const {});
        final permits = row['permits'];
        if (row['ok'] != true ||
            row['revoked'] == true ||
            permits is! List ||
            permits.isEmpty) {
          retire();
          return;
        }
        failures = 0;
      } catch (_) {
        if (++failures >= 2) retire();
      }
    });
    return () {
      live = false;
      timer.cancel();
    };
  }

  static String _permissionFor(QfrTouchAction action) => switch (action) {
        QfrTouchAction.copy => 'clipboard:read-host',
        QfrTouchAction.paste => 'clipboard:write-host',
        _ => 'input',
      };
}
