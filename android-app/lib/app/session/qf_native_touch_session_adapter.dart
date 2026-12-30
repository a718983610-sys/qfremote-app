import 'dart:async';

import 'qf_native_product_contract.dart';
import 'qf_native_touch_port.dart';

/// Android touch session adapter candidate (round7, isolated).
///
/// This is the missing registrar for round6's [QfrTouchSessionRegistry]:
/// nobody called register(), so bindTouch always returned null and the
/// native page stayed read-only. The adapter owns the session lifecycle:
///
///   attach(open, expectedRevision, executor)
///     -> POST touch/v1/open {deviceId, scopes} through the signed
///        executor (same ticket + P-256 proof channel as
///        QfrSoftwareNativePort, proof bound to the touch path)
///     -> server asks the host for consent per scope and only then returns
///        {binding, grantedScopes, expiresAtMs}
///     -> validate the echo against this exact open request, then
///        registry.register(...) so bindTouch can bind the surface
///   detach(open) / detachAll()
///     -> unregister immediately (surface loses permits), best-effort
///        POST touch/v1/close so the server releases held input and
///        invalidates the consent grant
///
/// Consent is host-side and asynchronous: attach() is started by
/// QfrSoftwareNativePort.open() without delaying the first frame, and the
/// page polls bindTouch until registration lands or the view ends (see
/// page-touch-poll.patch). Until registration, behaviour is exactly
/// today's read-only page. A denied/absent consent, malformed echo,
/// expired grant or stale attach (view closed during the host prompt)
/// registers nothing.
///
/// Scope mapping (round6 gap, pinned here): binding.revision must equal
/// [expectedRevision], the gateway access_revision string for this device
/// scope; the Dart access int is only its local序号. binding.session is
/// the server-minted touch session id. grantedScopes is the consent
/// snapshot; the server re-checks permits on every begin/finish anyway.
///
/// The executor is injected by QfrSoftwareNativePort and bound to the live
/// login session: this file opens no HTTP client, invents no token and
/// reads no cookies/preferences.
typedef QfrTouchSignedExecutor = Future<Map<String, dynamic>> Function(
  String path,
  Map<String, Object?> body,
);

const _touchPrefix = '/license/api/qfcore/touch/v1/';
const _ops = {'open', 'close', 'begin', 'finish', 'status'};
const _scopes = {'input', 'clipboard:read-host', 'clipboard:write-host'};
final _revision = RegExp(
  r'^[1-9][0-9]*\.[1-9][0-9]*\.(?:0|[1-9][0-9]*)\.[1-9][0-9]*$',
);

final class QfrTouchSessionAdapter {
  QfrTouchSessionAdapter(this._registry);

  final QfrTouchSessionRegistry _registry;
  int _epoch = 0;
  QfrNativeOpen? _attachedOpen;
  QfrNativeOpen? _pendingOpen;
  void Function()? _unregister;
  Timer? _expiry;
  QfrTouchSignedExecutor? _executor;

  bool get attached => _unregister != null;

  /// Transport routing for the registered port: op -> signed touch path.
  /// Unknown ops never leave the device.
  QfrTouchTransport _transport(QfrTouchSignedExecutor executor) {
    return (op, body) {
      if (!_ops.contains(op)) {
        throw const FormatException('Unknown touch op');
      }
      return executor('$_touchPrefix$op', body);
    };
  }

  /// Starts the consent handshake for [open]. Returns true only when a
  /// validated registration is live in the registry. Safe to call while a
  /// previous attach is pending: the newer call supersedes it, and a late
  /// consent for the superseded open is closed server-side, never
  /// registered.
  Future<bool> attach(
    QfrNativeOpen open, {
    required String expectedRevision,
    required QfrTouchSignedExecutor executor,
    Set<String> scopes = _scopes,
  }) async {
    if (scopes.isEmpty || !scopes.every(_scopes.contains) ||
        !_revision.hasMatch(expectedRevision)) {
      return false;
    }
    detachAll(notifyServer: true);
    final epoch = ++_epoch;
    _pendingOpen = open;
    Map<String, dynamic> row;
    try {
      row = await executor('${_touchPrefix}open', {
        'deviceId': open.device.id,
        'scopes': scopes.toList()..sort(),
      });
    } catch (_) {
      return false; // no consent / no route / dead login: stay read-only
    }
    if (identical(_pendingOpen, open)) _pendingOpen = null;
    if (epoch != _epoch) {
      // View closed or superseded during the host prompt: close the
      // just-granted server session instead of registering it.
      unawaited(_closeQuietly(executor));
      return false;
    }
    final registration = _parseRegistration(
      open,
      expectedRevision: expectedRevision,
      requestedScopes: scopes,
      row: row,
      executor: executor,
    );
    if (registration == null) {
      unawaited(_closeQuietly(executor));
      return false;
    }
    _attachedOpen = open;
    _executor = executor;
    _unregister = _registry.register(registration);
    final remaining = registration.expiresAt.difference(DateTime.now());
    _expiry = Timer(remaining, () {
      if (epoch == _epoch) detachAll(notifyServer: true);
    });
    return true;
  }

  QfrTouchSessionRegistration? _parseRegistration(
    QfrNativeOpen open, {
    required String expectedRevision,
    required Set<String> requestedScopes,
    required Map<String, dynamic> row,
    required QfrTouchSignedExecutor executor,
  }) {
    if (row['ok'] != true) return null;
    final binding = row['binding'];
    final granted = row['grantedScopes'];
    final expiresAtMs = row['expiresAtMs'];
    if (binding is! Map<String, dynamic> ||
        binding.length != 4 ||
        granted is! List ||
        expiresAtMs is! int) {
      return null;
    }
    final account = binding['account'];
    final device = binding['device'];
    final session = binding['session'];
    final revision = binding['revision'];
    if (account is! String ||
        account.isEmpty ||
        account.length > 96 ||
        device != open.device.id ||
        session is! String ||
        session.isEmpty ||
        session.length > 256 ||
        revision != expectedRevision) {
      return null;
    }
    final grantedScopes = <String>{};
    for (final scope in granted) {
      if (scope is! String ||
          !_scopes.contains(scope) ||
          !requestedScopes.contains(scope) ||
          !grantedScopes.add(scope)) {
        return null;
      }
    }
    if (grantedScopes.isEmpty) return null;
    final expiresAt = DateTime.fromMillisecondsSinceEpoch(
      expiresAtMs,
      isUtc: true,
    );
    // Grant must be live and must not outlive the login ticket that
    // authenticates every touch op.
    if (!expiresAt.isAfter(DateTime.now()) ||
        expiresAt.isAfter(open.login.expiresAt)) {
      return null;
    }
    final registration = QfrTouchSessionRegistration(
      account: open.login.account,
      generation: open.login.generation,
      device: open.device.id,
      binding: open.device.binding,
      access: open.device.access,
      session: session,
      revision: revision as String,
      grantedScopes: grantedScopes,
      expiresAt: expiresAt,
      transport: _transport(executor),
    );
    return registration.valid ? registration : null;
  }

  Future<void> _closeQuietly(QfrTouchSignedExecutor executor) async {
    try {
      await executor('${_touchPrefix}close', const {});
    } catch (_) {
      // Server-side grant expiry / revocation is the backstop.
    }
  }

  /// Unregisters the session for [open] (no-op for a foreign open) and
  /// best-effort closes it server-side. Called from
  /// QfrSoftwareNativePort.stop().
  void detach(QfrNativeOpen open) {
    if (!identical(_attachedOpen, open) &&
        !identical(_pendingOpen, open)) {
      return; // foreign open: its stop must not kill this session
    }
    // A pending attach for this open must not register after stop().
    detachAll(notifyServer: true);
  }

  /// Unregisters whatever is live. Called on logout, fresh login and
  /// session close, where the account object / generation changes and any
  /// old registration would fail scope matching anyway.
  void detachAll({bool notifyServer = false}) {
    _epoch++;
    _expiry?.cancel();
    _expiry = null;
    final unregister = _unregister;
    _unregister = null;
    _attachedOpen = null;
    _pendingOpen = null;
    unregister?.call();
    final executor = _executor;
    _executor = null;
    if (notifyServer && executor != null) {
      unawaited(_closeQuietly(executor));
    }
  }
}
