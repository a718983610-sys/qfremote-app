import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data' show BytesBuilder;

import 'package:flutter/foundation.dart';

import '../../core/constants.dart';
import 'qf_native_product_contract.dart';
import 'qf_native_software_wire.dart';

/// Implement with the OS/app-protected key. Only canonical request bytes go
/// into SHA256withECDSA; no private-key export or alternate signing route.
abstract interface class QfrProtectedNativeP256Key {
  Future<Uint8List> publicSpki();
  Future<Uint8List> signSha256EcdsaDer(Uint8List bytes);
}

/// From the app-owned independent fresh native login. A provider never reads
/// browser cookies, derives credentials from a device URL, or exports a key.
@immutable
final class QfrSoftwareFreshIdentity {
  const QfrSoftwareFreshIdentity({
    required this.nonce,
    required this.compactTicket,
    required this.key,
  });
  final String nonce;
  final String compactTicket;
  final QfrProtectedNativeP256Key key;
}

/// Already-approved app composition supplies native bootstrap and the
/// independently pinned Ed25519 issuer verifier. The product page does not
/// generate a login token, run a prior Web sign-in, or discover an endpoint.
abstract interface class QfrSoftwareBootstrap {
  Future<QfrNativeMarker> readApprovedMarker(QfrNativeChallenge challenge);
  Future<QfrSoftwareFreshIdentity> freshLogin(QfrNativeChallenge challenge);
  Future<bool> verifyPinnedIssuer(Uint8List message, Uint8List signature);
  void retire(QfrSoftwareFreshIdentity identity);
}

final class QfrSoftwareNativePort implements QfrNativeProductPort {
  QfrSoftwareNativePort({
    required String gateway,
    required String issuer,
    required String deployment,
    required QfrSoftwareBootstrap bootstrap,
  }) : this._(kServerOrigin, gateway, issuer, deployment, bootstrap, null);

  /// Explicit test-only CA and literal loopback HTTPS. The debug build define
  /// is also required; neither it nor this constructor can override production.
  QfrSoftwareNativePort.isolated({
    required String origin,
    required String gateway,
    required String issuer,
    required String deployment,
    required QfrSoftwareBootstrap bootstrap,
    required SecurityContext trust,
  }) : this._(origin, gateway, issuer, deployment, bootstrap, trust);

  QfrSoftwareNativePort._(
    this._origin,
    this._gateway,
    this._issuer,
    this._deployment,
    this._bootstrap,
    this._testTrust,
  ) {
    if (!QfrNativeProductBinding.allowsOrigin(_origin) ||
        (_testTrust != null && _origin == kServerOrigin) ||
        (_testTrust == null && _origin != kServerOrigin) ||
        !QfrNativeWire.identifier(_gateway) ||
        !QfrNativeWire.identifier(_issuer) ||
        !QfrNativeWire.identifier(_deployment)) {
      throw StateError('Native Software binding rejected');
    }
  }

  final String _origin;
  final String _gateway;
  final String _issuer;
  final String _deployment;
  final QfrSoftwareBootstrap _bootstrap;
  final SecurityContext? _testTrust;
  _Session? _current;
  int _generation = 0;
  _OpenView? _view;
  _LocalViewIntent? _parked;

  void _checkChallenge(QfrNativeChallenge challenge) {
    if (challenge.origin != _origin || !QfrNativeWire.hash(challenge.nonce)) {
      throw const FormatException('Invalid native challenge');
    }
  }

  @override
  Future<QfrNativeMarker> probe(QfrNativeChallenge challenge) {
    _checkChallenge(challenge);
    return _bootstrap.readApprovedMarker(challenge);
  }

  int _now() => DateTime.now().millisecondsSinceEpoch ~/ 1000;
  static const _proofMaxAge = Duration(seconds: 4);
  static const _deadline = Duration(seconds: 6);

  @override
  Future<QfrNativeLogin> freshLogin(QfrNativeChallenge challenge) async {
    _checkChallenge(challenge);
    final epoch = ++_generation;
    final previous = _current;
    if (previous != null) _closeSession(previous);
    final identity = await _bootstrap.freshLogin(challenge);
    _Session? armed;
    try {
      if (identity.nonce != challenge.nonce || epoch != _generation) {
        throw const FormatException();
      }
      final compact = identity.compactTicket;
      final pieces = compact.split('.');
      if (compact.length > 3060 || pieces.length != 2) {
        throw const FormatException();
      }
      final raw = QfrNativeWire.decodeBase64url(pieces[0], maximum: 2048);
      final signature = QfrNativeWire.decodeBase64url(pieces[1], maximum: 64);
      final signed = Uint8List.fromList([
        ...utf8.encode('qfr.native-session/1\n'),
        ...raw,
      ]);
      if (signature.length != 64 ||
          !await _bootstrap.verifyPinnedIssuer(signed, signature)) {
        throw const FormatException('Unverified native ticket');
      }
      final row = QfrNativeWire.ticketClaims(raw);
      if (row['schema'] != 'qfr.native-session.v1' ||
          row['audience'] != QfrNativeWire.audience ||
          row['issuer'] != _issuer ||
          row['deployment'] != _deployment ||
          row['origin'] != _origin ||
          row['channel'] != 'software' ||
          row['purpose'] != 'readonly' ||
          row['application'] != 'android' ||
          !QfrNativeWire.hash(row['token_id']) ||
          !QfrNativeWire.hash(row['session_hash']) ||
          !QfrNativeWire.identifier(row['account_id']) ||
          !QfrNativeWire.identifier(row['login_id']) ||
          !QfrNativeWire.positive(row['login_generation']) ||
          !QfrNativeWire.positive(row['issued_at_unix']) ||
          !QfrNativeWire.positive(row['expires_at_unix']) ||
          row['proof_key'] is! String) {
        throw const FormatException('Native lease scope rejected');
      }
      final issued = row['issued_at_unix'] as int;
      final expires = row['expires_at_unix'] as int;
      var now = _now();
      // Device clocks routinely lag the issuer by a second or two; a lease
      // issued slightly "in the future" locally is not forged or stale.
      // Wait (bounded) until local time reaches issued_at so proof stamps
      // still satisfy the server-side at >= issued_at check, instead of
      // failing the login intermittently on second boundaries. A lease
      // from far in the future is still rejected outright.
      if (issued > now + 5 || expires <= now || expires - issued > 90) {
        throw const FormatException('Native lease expired or not current');
      }
      if (issued > now) {
        await Future<void>.delayed(Duration(seconds: issued - now));
        now = _now();
        if (expires <= now || epoch != _generation) {
          throw const FormatException('Native lease expired or not current');
        }
      }
      final actualPublic = await identity.key.publicSpki();
      final expectedPublic = QfrNativeWire.decodeBase64url(
        row['proof_key'] as String,
        maximum: 96,
      );
      if (!QfrNativeWire.isP256Spki(actualPublic) ||
          !listEquals(expectedPublic, actualPublic) ||
          epoch != _generation) {
        throw const FormatException('Native lease key mismatch');
      }
      final login = QfrNativeLogin(
        origin: _origin,
        gateway: _gateway,
        authority: _issuer,
        nonce: challenge.nonce,
        account: Object(),
        generation: row['login_generation'] as int,
        expiresAt: DateTime.fromMillisecondsSinceEpoch(
          expires * 1000,
          isUtc: true,
        ),
      );
      armed = _Session(
        login,
        identity,
        row['account_id'] as String,
        row['login_id'] as String,
        issued,
        expires,
      );
      _current = armed;
      final json = await _json(armed, 'identify', challenge.nonce);
      _envelope(armed, json, challenge.nonce, const {});
      return login;
    } catch (error) {
      // Static failure stage only; never ticket/credential material.
      // ignore: avoid_print
      print('qfremote.native login confirmation failed: '
          '${error.runtimeType} '
          '${error is FormatException ? error.message : ''}');
      if (armed == null) {
        _bootstrap.retire(identity);
      } else if (identical(_current, armed)) {
        _closeSession(armed);
      }
      throw const FormatException('Native login confirmation failed');
    }
  }

  bool _live(_Session session) =>
      identical(_current, session) &&
      session.issued <= _now() &&
      _now() < session.expires;

  _Session _session(QfrNativeLogin login) {
    final s = _current;
    if (s == null || !identical(s.login, login) || !_live(s)) {
      throw const FormatException('Native login unavailable');
    }
    return s;
  }

  Future<HttpClientResponse> _send(
    _Session session,
    _Call call,
    Uint8List body,
    String nonce,
  ) async {
    if (!_live(session) || call.stopped) throw const FormatException();
    final stamp = _now();
    final waited = Stopwatch()..start();
    final ticket = session.identity.compactTicket;
    final message = QfrNativeWire.requestMessage(
      origin: _origin,
      compactTicket: ticket,
      body: body,
      nonce: nonce,
      unixTime: stamp,
    );
    final der = await session.identity.key
        .signSha256EcdsaDer(message)
        .timeout(_proofMaxAge);
    if (waited.elapsed >= _proofMaxAge || !_live(session) || call.stopped) {
      throw const FormatException();
    }
    final proof = QfrNativeWire.base64url(QfrNativeWire.p1363FromDer(der));
    // Hand off at most one idle metadata connection inside this login.
    // Each in-flight call still owns its client and can be cancelled in isolation.
    final client = (session.idleClient ?? HttpClient(context: _testTrust))
      ..autoUncompress = false
      ..connectionTimeout = _deadline
      ..findProxy = ((_) => 'DIRECT');
    session.idleClient = null;
    call.client = client;
    final request = await client
        .postUrl(Uri.parse('$_origin${QfrNativeWire.path}'))
        .timeout(_deadline);
    if (call.stopped || !_live(session) || waited.elapsed >= _proofMaxAge) {
      throw const FormatException();
    }
    request
      ..followRedirects = false
      ..persistentConnection = true
      ..contentLength = body.length;
    request.headers.contentType = ContentType.json;
    request.headers.set(HttpHeaders.authorizationHeader, 'QFRNative1 $ticket');
    request.headers.set('X-QFR-Native-Proof', 'v1.$nonce.$stamp.$proof');
    request.add(body);
    final response = await request.close().timeout(_deadline);
    if (!_live(session) ||
        call.stopped ||
        response.statusCode != 200 ||
        response.isRedirect ||
        response.redirects.isNotEmpty ||
        response.headers.value(HttpHeaders.locationHeader) != null ||
        response.headers.value(HttpHeaders.contentEncodingHeader) != null ||
        response.headers.value(HttpHeaders.setCookieHeader) != null ||
        response.headers.value('x-qfr-view-continuity') != null ||
        !_noStore(response.headers.value(HttpHeaders.cacheControlHeader))) {
      throw const FormatException('Native gateway response not accepted');
    }
    return response;
  }

  bool _noStore(String? value) =>
      value?.split(',').any((k) => k.trim().toLowerCase() == 'no-store') ==
      true;

  Future<Map<String, dynamic>> _json(
    _Session session,
    String action,
    String nonce, {
    String? after,
    String? device,
    _OpenView? opening,
  }) async {
    final call = _Call()..limit(_deadline);
    final body = QfrNativeWire.body(action, after: after, deviceId: device);
    session.calls.add(call);
    opening?.calls.add(call);
    try {
      final response = await _send(session, call, body, nonce);
      if (response.headers.contentType?.mimeType != 'application/json' ||
          response.contentLength > 65536) {
        throw const FormatException();
      }
      final content = BytesBuilder(copy: false);
      await for (final chunk in response.timeout(_deadline)) {
        if (content.length + chunk.length > 65536) {
          throw const FormatException();
        }
        content.add(chunk);
      }
      final decoded = jsonDecode(utf8.decode(content.takeBytes()));
      if (decoded is! Map<String, dynamic> || !_live(session) || call.stopped) {
        throw const FormatException();
      }
      if (session.idleClient == null && response.persistentConnection) {
        session.idleClient = call.client;
        call.client = null;
      }
      return decoded;
    } finally {
      session.calls.remove(call);
      opening?.calls.remove(call);
      call.abort();
    }
  }

  static const _standard = {
    'ok',
    'schema',
    'audience',
    'channel',
    'request_nonce',
    'login',
    'view_available',
  };

  void _envelope(
    _Session session,
    Map<String, dynamic> row,
    String nonce,
    Set<String> payload,
  ) {
    QfrNativeWire.exact(row, {..._standard, ...payload});
    final login = QfrNativeWire.exact(row['login'], {
      'account_id',
      'login_id',
      'login_generation',
      'expires_at_ms',
    });
    if (row['ok'] != true ||
        row['schema'] != QfrNativeWire.responseSchema ||
        row['audience'] != QfrNativeWire.audience ||
        row['channel'] != 'software' ||
        row['request_nonce'] != nonce ||
        // view_available=false is honest when no readonly worker is
        // provisioned; login/directory must still work, view refuses.
        row['view_available'] is! bool ||
        login['account_id'] != session.account ||
        login['login_id'] != session.loginId ||
        login['login_generation'] != session.login.generation ||
        login['expires_at_ms'] != session.expires * 1000) {
      throw const FormatException('Native gateway or login mismatch');
    }
  }

  @override
  Future<QfrNativeDirectory> directory(
    QfrNativeChallenge challenge,
    QfrNativeLogin signedIn, {
    String? after,
  }) async {
    _checkChallenge(challenge);
    final session = _session(signedIn);
    final row = await _json(
      session,
      'directory',
      challenge.nonce,
      after: after,
    );
    _envelope(session, row, challenge.nonce, const {'devices', 'nextAfter'});
    final raw = row['devices'];
    final cursor = row['nextAfter'];
    if (raw is! List ||
        raw.length > 32 ||
        (cursor != null && !QfrNativeWire.identifier(cursor))) {
      throw const FormatException();
    }
    final staged = <String, _DeviceScope>{};
    final devices = <QfrNativeDevice>[];
    var previous = after;
    for (final item in raw) {
      final r = QfrNativeWire.exact(item, {
        ..._DeviceScope.fields,
        'name',
        'platform',
        'online',
        'busy',
      });
      final scope = _DeviceScope.parse(r, _now(), session.expires);
      final name = r['name'];
      final platform = r['platform'];
      if (name is! String ||
          name.contains(RegExp(r'[<>]')) ||
          platform is! String ||
          platform.isEmpty ||
          platform.length > 128 ||
          r['online'] is! bool ||
          r['busy'] is! bool ||
          (previous != null && scope.device.compareTo(previous) <= 0)) {
        throw const FormatException();
      }
      previous = scope.device;
      final access = session.revisionIds.putIfAbsent(
        scope.exactRevision,
        () => session.revisionIds.length + 1,
      );
      final card = QfrNativeDevice(
        id: scope.device,
        label: name,
        binding: scope.binding,
        access: access,
      );
      if (!card.valid) throw const FormatException();
      staged[scope.device] = scope;
      devices.add(card);
    }
    if (cursor != null && (raw.length != 32 || cursor != previous)) {
      throw const FormatException();
    }
    if (after == null) session.devices.clear();
    session.devices.addAll(staged);
    return QfrNativeDirectory(
      login: signedIn,
      nonce: challenge.nonce,
      devices: devices,
      nextAfter: cursor as String?,
    );
  }

  Future<void> _revalidate(_OpenView view) async {
    final nonce = QfrNativeChallenge.randomNonce();
    final row = await _json(
      view.session,
      'revalidate',
      nonce,
      device: view.scope.device,
      opening: view,
    );
    _envelope(view.session, row, nonce, const {'device'});
    final scope = _DeviceScope.parse(
      QfrNativeWire.exact(row['device'], _DeviceScope.fields),
      _now(),
      view.session.expires,
    );
    if (!scope.same(view.scope) || !identical(_view, view)) {
      throw const FormatException('Original native device scope changed');
    }
  }

  @override
  Future<QfrNativeLease> open(QfrNativeOpen request) async {
    _checkChallenge(request.challenge);
    final session = _session(request.login);
    if (_view != null) throw const FormatException('Native media already open');
    final scope = session.devices[request.device.id];
    if (scope == null ||
        scope.binding != request.device.binding ||
        scope.validUntil <= _now() ||
        session.revisionIds[scope.exactRevision] != request.device.access) {
      throw const FormatException();
    }
    final previous = _parked;
    _parked = null;
    if (request.continuity != null &&
        (previous == null ||
            !identical(request.continuity, previous) ||
            !identical(previous.session, session) ||
            !previous.scope.same(scope))) {
      throw const FormatException('Stale native local view intent');
    }
    final view = _OpenView(request, scope, session);
    _view = view;
    view.expire = Timer(
      const Duration(seconds: 22),
      () => stop(request, preserveContinuity: false),
    );
    final call = _Call();
    view.calls.add(call);
    session.calls.add(call);
    try {
      if (request.continuity != null && previous != null) {
        final cleanupAge = previous.cleanupAge;
        if (cleanupAge == null) throw const FormatException();
        const closeBudget = Duration(milliseconds: 1400);
        if (cleanupAge.elapsed < closeBudget) {
          await Future<void>.delayed(closeBudget - cleanupAge.elapsed);
        }
        if (!identical(_view, view) || !_live(session) || call.stopped) {
          throw const FormatException();
        }
      }
      // v1 media does not echo a signed nonce/scope; current authoritative
      // revalidation both before the open and after its TLS response before
      // releasing any first-frame bytes ties to the exact selected scope.
      await _revalidate(view);
      final response = await _send(
        session,
        call,
        QfrNativeWire.body('view', deviceId: scope.device),
        request.challenge.nonce,
      );
      if (response.headers.value(HttpHeaders.contentTypeHeader) !=
              qfrNativeFrameMime ||
          response.headers.value('cross-origin-resource-policy') !=
              'same-origin' ||
          response.headers.value('x-content-type-options') != 'nosniff') {
        throw const FormatException('Expected exact native QFV1 stream');
      }
      await _revalidate(view);
      if (call.stopped || !identical(_view, view)) {
        throw const FormatException();
      }
      final intent = _LocalViewIntent(session, scope, request);
      view.intent = intent;
      return QfrNativeLease(
        login: request.login,
        // This binds the native HTTP request object. It is explicitly not a
        // server-echoed response nonce or a media continuation credential.
        nonce: request.challenge.nonce,
        origin: _origin,
        device: request.device,
        mime: qfrNativeFrameMime,
        bytes: _media(view, call, response),
        continuity: intent,
      );
    } catch (error) {
      stop(request, preserveContinuity: false);
      if (error is SocketException || error is HttpException || error is TimeoutException) {
        rethrow;
      }
      throw const FormatException('Current native media not authorized');
    }
  }

  Stream<List<int>> _media(
    _OpenView view,
    _Call call,
    HttpClientResponse response,
  ) async* {
    try {
      await for (final part in response) {
        if (call.stopped || !identical(_view, view) || !_live(view.session)) {
          throw const FormatException('Native media retired');
        }
        yield part;
      }
    } finally {
      view.session.calls.remove(call);
      view.calls.remove(call);
      call.abort();
    }
  }

  @override
  void stop(QfrNativeOpen active, {required bool preserveContinuity}) {
    final view = _view;
    if (view == null || !identical(view.request, active)) {
      if (!preserveContinuity && identical(_parked?.request, active)) {
        _parked = null;
      }
      return;
    }
    _view = null;
    _parked = preserveContinuity && _live(view.session) ? view.intent : null;
    _parked?.cleanupAge = Stopwatch()..start();
    view.expire?.cancel();
    for (final pending in view.calls) {
      pending.abort();
      view.session.calls.remove(pending);
    }
    view.calls.clear();
  }

  @override
  void logout(QfrNativeLogin login) {
    final session = _current;
    if (session != null && identical(session.login, login)) {
      ++_generation;
      // Ask the server to revoke exactly this ticket/session, presenting
      // the ticket plus a fresh device proof (same authentication as
      // identify/directory). Local logout is immediate and does not wait
      // on the network; if the request cannot land, the ticket still dies
      // at its <=90s expiry and nothing local remains usable.
      unawaited(_revokeRemote(session));
      _closeSession(session);
    }
  }

  Future<void> _revokeRemote(_Session session) async {
    final client = HttpClient(context: _testTrust)
      ..autoUncompress = false
      ..connectionTimeout = _deadline
      ..findProxy = ((_) => 'DIRECT');
    try {
      final nonce = QfrNativeChallenge.randomNonce();
      final body = QfrNativeWire.body('logout');
      final stamp = _now();
      final ticket = session.identity.compactTicket;
      final message = QfrNativeWire.requestMessage(
        origin: _origin,
        compactTicket: ticket,
        body: body,
        nonce: nonce,
        unixTime: stamp,
      );
      final der = await session.identity.key
          .signSha256EcdsaDer(message)
          .timeout(_proofMaxAge);
      final proof = QfrNativeWire.base64url(QfrNativeWire.p1363FromDer(der));
      final request = await client
          .postUrl(Uri.parse('$_origin${QfrNativeWire.path}'))
          .timeout(_deadline);
      request
        ..followRedirects = false
        ..persistentConnection = false
        ..contentLength = body.length;
      request.headers.contentType = ContentType.json;
      request.headers.set(HttpHeaders.authorizationHeader, 'QFRNative1 $ticket');
      request.headers.set('X-QFR-Native-Proof', 'v1.$nonce.$stamp.$proof');
      request.add(body);
      final response = await request.close().timeout(_deadline);
      final text = await response
          .transform(utf8.decoder)
          .join()
          .timeout(_deadline);
      final row = jsonDecode(text);
      final loginRow = row is Map<String, dynamic> ? row['login'] : null;
      if (response.statusCode != 200 ||
          row is! Map<String, dynamic> ||
          row['ok'] != true ||
          row['revoked'] != true ||
          row['request_nonce'] != nonce ||
          loginRow is! Map<String, dynamic> ||
          loginRow['account_id'] != session.account ||
          loginRow['login_id'] != session.loginId) {
        throw const FormatException('Native logout revoke not confirmed');
      }
    } catch (error) {
      // Static failure stage only; never ticket/credential material.
      // ignore: avoid_print
      print('qfremote.native logout revoke unconfirmed: '
          '${error.runtimeType}');
    } finally {
      client.close(force: true);
    }
  }

  void _closeSession(_Session previous) {
    _current = null;
    final view = _view;
    if (view != null) stop(view.request, preserveContinuity: false);
    _parked = null;
    for (final call in previous.calls) {
      call.abort();
    }
    previous.calls.clear();
    previous.idleClient?.close(force: true);
    previous.idleClient = null;
    previous.devices.clear();
    previous.revisionIds.clear();
    try {
      _bootstrap.retire(previous.identity);
    } catch (_) {
      // The app no longer holds a usable reference; issuer owns server revoke.
    }
  }
}

final class _Call {
  HttpClient? client;
  Timer? _timer;
  void limit(Duration duration) => _timer = Timer(duration, abort);
  bool stopped = false;
  void abort() {
    stopped = true;
    _timer?.cancel();
    _timer = null;
    client?.close(force: true);
    client = null;
  }
}

final class _Session {
  _Session(
    this.login,
    this.identity,
    this.account,
    this.loginId,
    this.issued,
    this.expires,
  );
  final QfrNativeLogin login;
  final QfrSoftwareFreshIdentity identity;
  final String account;
  final String loginId;
  final int issued;
  final int expires;
  HttpClient? idleClient;
  final calls = <_Call>{};
  final devices = <String, _DeviceScope>{};
  final revisionIds = <String, int>{};
}

final class _DeviceScope {
  const _DeviceScope(
    this.device,
    this.binding,
    this.exactRevision,
    this.validUntil,
  );
  static const fields = {
    'id',
    'binding_revision',
    'access_revision',
    'valid_until_unix',
  };
  final String device;
  final int binding;
  final String exactRevision;
  final int validUntil;

  static _DeviceScope parse(Map<String, dynamic> row, int now, int expires) {
    final id = row['id'], binding = row['binding_revision'];
    final revision = row['access_revision'], valid = row['valid_until_unix'];
    final punctuation = RegExp(
      r'^[1-9][0-9]*\.[1-9][0-9]*\.(?:0|[1-9][0-9]*)\.[1-9][0-9]*$',
    );
    if (!QfrNativeWire.identifier(id) ||
        !QfrNativeWire.positive(binding) ||
        revision is! String ||
        revision.length > 67 ||
        !punctuation.hasMatch(revision) ||
        revision
            .split('.')
            .any(
              (part) =>
                  (int.tryParse(part) ?? 9007199254740992) > 9007199254740991,
            ) ||
        valid is! int ||
        valid <= now ||
        valid > expires) {
      throw const FormatException('Invalid Software device authority scope');
    }
    return _DeviceScope(id as String, binding as int, revision, valid);
  }

  bool same(_DeviceScope other) =>
      device == other.device &&
      binding == other.binding &&
      exactRevision == other.exactRevision &&
      validUntil == other.validUntil;
}

final class _OpenView {
  _OpenView(this.request, this.scope, this.session);
  final QfrNativeOpen request;
  final _DeviceScope scope;
  final _Session session;
  final calls = <_Call>{};
  Timer? expire;
  _LocalViewIntent? intent;
}

final class _LocalViewIntent {
  _LocalViewIntent(this.session, this.scope, this.request);
  final _Session session;
  final _DeviceScope scope;
  final QfrNativeOpen request;
  Stopwatch? cleanupAge;
}
