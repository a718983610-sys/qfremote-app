import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../core/constants.dart';

const _deviceRoute = '$kServerOrigin/#devices';
final _endpoint = Uri.parse('$kServerOrigin/license/api/qfcore/view');
final _sha256 = RegExp(r'^[a-f0-9]{64}$');
final _deviceId = RegExp(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$');
const _maxContinuityAge = Duration(seconds: 90);
const _firstFrameDeadline = Duration(seconds: 22);

/// Snapshot only from the paired, native-controlled view adapter. Do not
/// construct from JS handler arguments, an HTML attribute, or a URL alone.
/// Epoch objects are unique per committed document, login/authority scope and
/// selected view. They are process-local references, never serialized IDs.
@immutable
final class QfrReadOnlyScope {
  const QfrReadOnlyScope({
    required this.location,
    required this.document,
    required this.authority,
    required this.selection,
    required this.deviceId,
    required this.fingerprint,
    required this.verifiedTopLevelView,
  });

  final String location;
  final Object document;
  final Object authority;
  final Object selection;
  final String deviceId;
  final String fingerprint;
  final bool verifiedTopLevelView;

  bool _sameScope(QfrReadOnlyScope other) =>
      identical(document, other.document) &&
      identical(authority, other.authority) &&
      identical(selection, other.selection) &&
      deviceId == other.deviceId;
}

/// Unforgeable in-process handle for one attempt, not a network credential.
/// No browser cookie, page continuity header, cached pixels, or display name.
@immutable
final class QfrReadOnlyAttempt {
  const QfrReadOnlyAttempt._(
    this._scope,
    this._startedAt,
    this._previousProofAt,
  );
  final QfrReadOnlyScope _scope;
  final Duration _startedAt;
  final Duration? _previousProofAt;

  String get deviceId => _scope.deviceId;
  Uri get endpoint => _endpoint;
}

abstract interface class QfrReadOnlyViewHost {
  /// Re-read synchronously from the current committed main frame and active,
  /// verified login/selected device state; return null if unavailable.
  QfrReadOnlyScope? get verifiedCurrentScope;

  /// Cover/clear the native pixels before stopping the web stream. Discard all
  /// pending work unless preserving continuity in that same live document. If
  /// the paired page cannot be suspended, throw; never keep its proof anyway.
  void suspendView({required bool preserveDocumentContinuity});

  /// Notify the paired, still-mounted document about this one resume. It alone
  /// owns the proof and performs the existing same-origin read-only POST. This
  /// future signals only dispatch (not a fresh first frame). The adapter must
  /// claim the exact attempt immediately before dispatch and recheck before
  /// presenting pixels
  /// and wire all stop/logout/revocation/route network failures to retirement.
  Future<void> requestContinuation(QfrReadOnlyAttempt attempt);
}

/// Native, in-memory lifecycle policy for a future verified Android product
/// surface. Missing pairing is intentionally inert. It opens no page itself.
final class QfrReadOnlyForeground extends ChangeNotifier {
  QfrReadOnlyForeground({
    required QfrReadOnlyViewHost host,
    String? pairedWebFingerprint,
    Duration Function()? now,
  }) : _host = host,
       _pair = pairedWebFingerprint,
       _now = now ?? _monotonicNow();

  final QfrReadOnlyViewHost _host;
  final String? _pair;
  final Duration Function() _now;
  bool _foreground = false;
  bool _detached = false;
  QfrReadOnlyAttempt? _current;
  Duration? _firstFrameAt;
  bool _canContinue = false;
  bool _claimedContinuation = false;
  ({QfrReadOnlyScope scope, Duration issuedAt})? _park;
  Timer? _frameTimer;

  static Duration Function() _monotonicNow() {
    final elapsed = Stopwatch()..start();
    return () => elapsed.elapsed;
  }

  /// Safe default for a native privacy cover; not proof that an OS snapshot or
  /// an actual WebView is already wired to this flag.
  bool get covered {
    final current = _current;
    return current == null || !mayDisplay(current);
  }

  QfrReadOnlyScope? _currentScope() {
    try {
      final current = _host.verifiedCurrentScope;
      final pair = _pair;
      if (current == null ||
          pair == null ||
          pair.length != 64 ||
          !_sha256.hasMatch(pair) ||
          current.fingerprint != pair ||
          !current.verifiedTopLevelView ||
          current.location != _deviceRoute ||
          _deviceId.matchAsPrefix(current.deviceId)?.end !=
              current.deviceId.length ||
          current.deviceId == 'constructor') {
        return null;
      }
      return current;
    } catch (_) {
      return null;
    }
  }

  bool _sameCurrent(QfrReadOnlyScope old) {
    final current = _currentScope();
    return current != null && current._sameScope(old);
  }

  bool _within(Duration ageFrom, Duration limit) {
    final age = _now() - ageFrom;
    return age >= Duration.zero && age < limit;
  }

  /// Use only for a fresh selection from the authenticated device directory.
  QfrReadOnlyAttempt? beginUserSelectedView() {
    if (!_foreground || _detached || _current != null || _park != null) {
      return null;
    }
    final current = _currentScope();
    return current == null ? null : _begin(current);
  }

  QfrReadOnlyAttempt _begin(
    QfrReadOnlyScope scope, {
    Duration? previousProofAt,
  }) {
    final attempt = QfrReadOnlyAttempt._(scope, _now(), previousProofAt);
    _current = attempt;
    _frameTimer = Timer(_firstFrameDeadline, () => viewEnded(attempt));
    return attempt;
  }

  bool _mayReceiveFirstFrame(QfrReadOnlyAttempt attempt) =>
      _foreground &&
      !_detached &&
      identical(_current, attempt) &&
      _firstFrameAt == null &&
      _within(attempt._startedAt, _firstFrameDeadline) &&
      _sameCurrent(attempt._scope);

  /// Claim just before the one actual dispatch, without an intervening await.
  /// The original proof's conservative local lifetime does not start over.
  bool claimContinuation(QfrReadOnlyAttempt attempt) {
    final oldProofAt = attempt._previousProofAt;
    if (oldProofAt == null ||
        _claimedContinuation ||
        !_mayReceiveFirstFrame(attempt) ||
        !_within(oldProofAt, _maxContinuityAge)) {
      return false;
    }
    _claimedContinuation = true;
    return true;
  }

  /// Call only after verifying and painting the **new** response's first
  /// frame underneath the cover; a transport acknowledgement is insufficient.
  bool acceptFreshFirstFrame(
    QfrReadOnlyAttempt attempt, {
    required bool canContinue,
  }) {
    if (!identical(_current, attempt) || _firstFrameAt != null) return false;
    if (!_mayReceiveFirstFrame(attempt) ||
        (attempt._previousProofAt != null && !_claimedContinuation)) {
      invalidate();
      return false;
    }
    _firstFrameAt = _now();
    _canContinue = canContinue;
    _frameTimer?.cancel();
    _frameTimer = null;
    notifyListeners();
    return mayDisplay(attempt);
  }

  bool mayDisplay(QfrReadOnlyAttempt attempt) =>
      _foreground &&
      !_detached &&
      identical(_current, attempt) &&
      _firstFrameAt != null &&
      _sameCurrent(attempt._scope);

  /// Stream closed/denied or new authorized scope became stale. A stale
  /// callback from the stream we just paused must not affect its successor.
  void viewEnded(QfrReadOnlyAttempt attempt) {
    if (identical(_current, attempt)) invalidate();
  }

  void _forgetAttempt() {
    _current = null;
    _firstFrameAt = null;
    _canContinue = false;
    _claimedContinuation = false;
    _frameTimer?.cancel();
    _frameTimer = null;
  }

  void _suspend({required bool preserve}) {
    try {
      _host.suspendView(preserveDocumentContinuity: preserve);
    } catch (_) {
      _park = null;
      if (preserve) {
        // If parking failed, ask the host to destroy its local state instead.
        _suspend(preserve: false);
      }
    }
  }

  /// Mandatory for explicit stop, logout, authorization/device changes,
  /// offline, navigation, renderer loss, malformed responses and shutdown.
  void invalidate() {
    if (_current == null && _park == null) return;
    _park = null;
    _forgetAttempt();
    _suspend(preserve: false);
    notifyListeners();
  }

  void setForeground(bool foreground) {
    if (_detached || foreground == _foreground) return;
    _foreground = foreground;
    if (!foreground) {
      final old = _current;
      final issued = _firstFrameAt;
      if (old == null) return;
      if (_canContinue &&
          issued != null &&
          _within(issued, _maxContinuityAge) &&
          _sameCurrent(old._scope)) {
        _park = (scope: old._scope, issuedAt: issued);
      }
      _forgetAttempt();
      _suspend(preserve: _park != null);
      notifyListeners();
      return;
    }

    final parked = _park;
    _park = null; // consume local opportunity before any dispatch/await
    if (parked == null) return;
    if (!_within(parked.issuedAt, _maxContinuityAge) ||
        !_sameCurrent(parked.scope)) {
      _suspend(preserve: false);
      notifyListeners();
      return;
    }
    final attempt = _begin(parked.scope, previousProofAt: parked.issuedAt);
    unawaited(_dispatch(attempt));
  }

  Future<void> _dispatch(QfrReadOnlyAttempt attempt) async {
    try {
      if (!_mayReceiveFirstFrame(attempt)) {
        viewEnded(attempt);
        return;
      }
      await _host.requestContinuation(attempt);
    } catch (_) {
      viewEnded(attempt);
    }
  }

  void detach() {
    if (_detached) return;
    _detached = true;
    _foreground = false;
    invalidate();
  }

  @override
  void dispose() {
    detach();
    super.dispose();
  }
}
