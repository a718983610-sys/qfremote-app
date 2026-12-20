import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data' show BytesBuilder;

import 'package:cryptography/cryptography.dart';
import 'package:flutter/services.dart';

import '../../core/constants.dart';
import 'qf_native_product_contract.dart';
import 'qf_native_software_port.dart';
import 'qf_native_software_wire.dart';

const _bridge = MethodChannel('qfremote/bridge');
const _path = '/license/api/qfcore/account/v1';

final class _DeviceKey implements QfrProtectedNativeP256Key {
  _DeviceKey(this.spki);
  final Uint8List spki;

  @override
  Future<Uint8List> publicSpki() async => spki;

  @override
  Future<Uint8List> signSha256EcdsaDer(Uint8List bytes) async =>
      (await _bridge.invokeMethod<Uint8List>('native.sign', bytes))!;
}

// The independent public site publishes only the issuer public key and
// pairing hashes. Credentials never go to the site, redirects or a WebView.
Future<Uint8List> _request(Uri uri, [Map<String, String>? data]) async {
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
  try {
    return await (() async {
      final req = await client.openUrl(data == null ? 'GET' : 'POST', uri);
      req.followRedirects = false;
      req.headers.set('Cache-Control', 'no-store');
      if (data != null) {
        final bytes = utf8.encode(jsonEncode(data));
        req.headers.contentType = ContentType.json;
        req.contentLength = bytes.length;
        req.add(bytes);
      }
      final response = await req.close();
      if (response.statusCode != 200 || response.contentLength > 8192) {
        throw HttpException('Request refused', uri: uri);
      }
      final body = BytesBuilder();
      await for (final chunk in response) {
        if (chunk.length + body.length > 8192) throw const FormatException();
        body.add(chunk);
      }
      return body.takeBytes();
    })().timeout(const Duration(seconds: 10));
  } finally {
    client.close(force: true);
  }
}

final class NativeAccount implements QfrSoftwareBootstrap {
  NativeAccount._(this._issuerKey);
  final SimplePublicKey _issuerKey;
  late final QfrNativeProductBinding binding;
  ({String account, String password, bool register})? _input;

  static Future<NativeAccount> pair() async {
    final bytes = await _request(
      Uri.https('qfremote.top', '/.well-known/qfr-native-v1.json'),
    );
    final record = jsonDecode(utf8.decode(bytes)) as Map<String, dynamic>;
    if (record['origin'] != kServerOrigin ||
        record['schema'] != 'qfr.android-pair.v1') {
      throw const FormatException();
    }
    final key = QfrNativeWire.decodeBase64url(
      record['issuerKey'] as String,
      maximum: 32,
    );
    if (key.length != 32) throw const FormatException();
    final account = NativeAccount._(
      SimplePublicKey(key, type: KeyPairType.ed25519),
    );
    final gateway = record['gateway'] as String;
    final authority = record['authority'] as String;
    account.binding = QfrNativeProductBinding(
      origin: kServerOrigin,
      gateway: gateway,
      authority: authority,
      webAssetSha256: record['assetSha256'] as String,
      markerSha256: record['markerSha256'] as String,
      port: QfrSoftwareNativePort(
        gateway: gateway,
        issuer: authority,
        deployment: record['deployment'] as String,
        bootstrap: account,
      ),
    );
    if (!account.binding.configured) throw const FormatException();
    return account;
  }

  void prepare(String account, String password, bool register) {
    _input = (account: account, password: password, register: register);
  }

  void clear() {
    _input = null;
  }

  @override
  Future<QfrNativeMarker> readApprovedMarker(
    QfrNativeChallenge challenge,
  ) async => QfrNativeMarker(
    origin: kServerOrigin,
    nonce: challenge.nonce,
    bytes: await _request(Uri.parse('$kServerOrigin$_path/marker')),
  );

  @override
  Future<QfrSoftwareFreshIdentity> freshLogin(
    QfrNativeChallenge challenge,
  ) async {
    final input = _input;
    clear();
    if (input == null) throw const FormatException();
    final key = _DeviceKey(
      (await _bridge.invokeMethod<Uint8List>('native.rotate'))!,
    );
    if (!QfrNativeWire.isP256Spki(key.spki)) throw const FormatException();
    final path = input.register ? 'register' : 'login';
    final proofKey = QfrNativeWire.base64url(key.spki);
    final message = utf8.encode(
      'qfr.android-login/1\n$path\n${challenge.nonce}\n$proofKey\n',
    );
    final signature = await key.signSha256EcdsaDer(message);
    final bytes = await _request(Uri.parse('$kServerOrigin$_path/$path'), {
      'account': input.account,
      'password': input.password,
      'nonce': challenge.nonce,
      'proofKey': proofKey,
      'proof': QfrNativeWire.base64url(signature),
    });
    final response = jsonDecode(utf8.decode(bytes)) as Map<String, dynamic>;
    if (response['nonce'] != challenge.nonce) throw const FormatException();
    return QfrSoftwareFreshIdentity(
      nonce: challenge.nonce,
      compactTicket: response['ticket'] as String,
      key: key,
    );
  }

  @override
  Future<bool> verifyPinnedIssuer(Uint8List message, Uint8List signature) =>
      Ed25519().verify(
        message,
        signature: Signature(signature, publicKey: _issuerKey),
      );

  @override
  void retire(QfrSoftwareFreshIdentity identity) {
    unawaited(
      _bridge
          .invokeMethod<void>(
            'native.retire',
            (identity.key as _DeviceKey).spki,
          )
          .catchError((Object _) {}),
    );
  }
}
