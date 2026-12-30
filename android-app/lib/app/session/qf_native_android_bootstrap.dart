import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'dart:typed_data';

import '../../core/constants.dart';
import '../../services/qf_bridge.dart';
import 'qf_native_product_contract.dart';
import 'qf_native_software_port.dart';
import 'qf_native_software_wire.dart';
import 'qf_native_touch_port.dart';

/// Android composition for the native product entry.
///
/// Trust inputs arrive only as build-time `--dart-define` values provisioned
/// by the release pipeline (gateway/authority/deployment identifiers, the
/// pinned marker and web-asset hashes, and the issuer Ed25519 public key).
/// When any define is missing or malformed the composition is null and the
/// entry keeps showing the honest unavailable screen: no deep link,
/// preference, browser cookie or user input can enable the native session.
abstract final class QfrNativeComposition {
  /// Touch sessions registered by QfrTouchSessionAdapter inside
  /// QfrSoftwareNativePort after server-side host consent. Empty until
  /// then: bindTouch returns null and the page stays read-only.
  static final touchRegistry = QfrTouchSessionRegistry();

  static const _gateway = String.fromEnvironment('QFR_NATIVE_GATEWAY');
  static const _authority = String.fromEnvironment('QFR_NATIVE_AUTHORITY');
  static const _deployment = String.fromEnvironment('QFR_NATIVE_DEPLOYMENT');
  static const _webAssetSha256 =
      String.fromEnvironment('QFR_NATIVE_WEB_ASSET_SHA256');
  static const _markerSha256 =
      String.fromEnvironment('QFR_NATIVE_MARKER_SHA256');
  static const _issuerPublicKeySpki =
      String.fromEnvironment('QFR_NATIVE_ISSUER_PUBLIC_KEY_SPKI');

  static bool get provisioned =>
      QfrNativeWire.identifier(_gateway) &&
      QfrNativeWire.identifier(_authority) &&
      QfrNativeWire.identifier(_deployment) &&
      QfrNativeWire.hash(_webAssetSha256) &&
      QfrNativeWire.hash(_markerSha256) &&
      _validIssuerKey(_issuerPublicKeySpki);

  static bool _validIssuerKey(String value) {
    try {
      final bytes = QfrNativeWire.decodeBase64url(value, maximum: 64);
      // Ed25519 SubjectPublicKeyInfo is a fixed 44-byte DER structure.
      return bytes.length == 44 && bytes[0] == 0x30 && bytes[1] == 0x2a;
    } catch (_) {
      return false;
    }
  }

  static QfrNativeProductBinding? fromEnvironment() {
    if (!provisioned) return null;
    final bootstrap = QfrAndroidNativeBootstrap(
      issuerPublicKeySpki: _issuerPublicKeySpki,
    );
    return QfrNativeProductBinding(
      origin: kServerOrigin,
      gateway: _gateway,
      authority: _authority,
      webAssetSha256: _webAssetSha256,
      markerSha256: _markerSha256,
      bindTouch: touchRegistry.bind,
      port: QfrSoftwareNativePort(
        gateway: _gateway,
        issuer: _authority,
        deployment: _deployment,
        bootstrap: bootstrap,
        touchRegistry: touchRegistry,
      ),
    );
  }
}

/// P-256 proof key held in the Android Keystore. The private key never
/// leaves the keystore; Dart only receives the public SPKI and DER
/// signatures over canonical request bytes.
final class QfrAndroidKeystoreKey implements QfrProtectedNativeP256Key {
  static const _channel = QfBridge.channel;

  @override
  Future<Uint8List> publicSpki() async {
    final encoded = await _channel.invokeMethod<String>(
      'nativeKey.publicSpki',
    );
    if (encoded == null) throw const FormatException('Native key unavailable');
    final bytes = base64Decode(encoded);
    if (!QfrNativeWire.isP256Spki(bytes)) {
      throw const FormatException('Native key rejected');
    }
    return bytes;
  }

  @override
  Future<Uint8List> signSha256EcdsaDer(Uint8List bytes) async {
    final encoded = await _channel.invokeMethod<String>('nativeKey.sign', {
      'message': base64Encode(bytes),
    });
    if (encoded == null) throw const FormatException('Native sign failed');
    return base64Decode(encoded);
  }
}

/// Bootstrap backed by the native login issuer endpoints
/// (server/product-session/native-login-issuer.cjs):
///  - marker: GET /license/api/qfcore/native-marker/v1 (hash-pinned by build)
///  - login:  POST /license/api/qfcore/native-login/v1 with the account
///    credentials the user types into the native prompt plus this device's
///    Keystore proof key; the issuer returns the 90-second ticket.
/// Credentials exist only for the duration of the login call and are never
/// stored, logged or sent anywhere else.
final class QfrAndroidNativeBootstrap implements QfrSoftwareBootstrap {
  QfrAndroidNativeBootstrap({required this.issuerPublicKeySpki});

  final String issuerPublicKeySpki;
  static const _channel = QfBridge.channel;
  static const _markerPath = '/license/api/qfcore/native-marker/v1';
  static const _loginPath = '/license/api/qfcore/native-login/v1';
  final _key = QfrAndroidKeystoreKey();

  HttpClient _client() => HttpClient()
    ..autoUncompress = false
    ..connectionTimeout = const Duration(seconds: 6)
    ..findProxy = ((_) => 'DIRECT');

  @override
  Future<QfrNativeMarker> readApprovedMarker(
    QfrNativeChallenge challenge,
  ) async {
    final client = _client();
    try {
      final request = await client
          .getUrl(Uri.parse('$kServerOrigin$_markerPath'))
          .timeout(const Duration(seconds: 6));
      request.followRedirects = false;
      final response = await request.close().timeout(
        const Duration(seconds: 6),
      );
      if (response.statusCode != 200) {
        throw const FormatException('Native marker unavailable');
      }
      final bytes = <int>[];
      await for (final chunk in response.timeout(
        const Duration(seconds: 6),
      )) {
        bytes.addAll(chunk);
        if (bytes.length > 4096) {
          throw const FormatException('Native marker too large');
        }
      }
      return QfrNativeMarker(
        origin: challenge.origin,
        nonce: challenge.nonce,
        bytes: bytes,
      );
    } finally {
      client.close(force: true);
    }
  }

  @override
  Future<QfrSoftwareFreshIdentity> freshLogin(
    QfrNativeChallenge challenge,
  ) async {
    final credentials = await _channel.invokeMapMethod<String, String>(
      'nativeLogin.promptCredentials',
    );
    final username = credentials?['username']?.trim() ?? '';
    final password = credentials?['password'] ?? '';
    if (username.isEmpty || password.isEmpty) {
      throw const FormatException('Native login cancelled');
    }
    final proofKey = await _key.publicSpki();
    final body = utf8.encode(
      jsonEncode({
        'username': username,
        'password': password,
        'proofKey': QfrNativeWire.base64url(proofKey),
        'application': 'android',
      }),
    );
    final client = _client();
    try {
      final request = await client
          .postUrl(Uri.parse('$kServerOrigin$_loginPath'))
          .timeout(const Duration(seconds: 10));
      request
        ..followRedirects = false
        ..persistentConnection = false
        ..contentLength = body.length;
      request.headers.contentType = ContentType.json;
      request.add(body);
      final response = await request.close().timeout(
        const Duration(seconds: 10),
      );
      final text = await response
          .transform(utf8.decoder)
          .join()
          .timeout(const Duration(seconds: 10));
      if (response.statusCode != 200) {
        throw const FormatException('Native login rejected');
      }
      final row = jsonDecode(text);
      final ticket = row is Map<String, dynamic>
          ? row['compactTicket']
          : null;
      if (ticket is! String || ticket.isEmpty || ticket.length > 3060) {
        throw const FormatException('Native login rejected');
      }
      return QfrSoftwareFreshIdentity(
        nonce: challenge.nonce,
        compactTicket: ticket,
        key: _key,
      );
    } finally {
      client.close(force: true);
    }
  }

  @override
  Future<bool> verifyPinnedIssuer(
    Uint8List message,
    Uint8List signature,
  ) async {
    final result = await _channel.invokeMethod<bool>(
      'nativeKey.verifyEd25519',
      {
        'publicKeySpki': base64Encode(
          QfrNativeWire.decodeBase64url(issuerPublicKeySpki, maximum: 64),
        ),
        'message': base64Encode(message),
        'signature': base64Encode(signature),
      },
    );
    return result == true;
  }

  @override
  void retire(QfrSoftwareFreshIdentity identity) {
    // The ticket is short-lived and process-local; nothing is persisted.
  }
}
