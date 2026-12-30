import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';

/// Exact 1810/1821 wire. This code validates and signs requests; it does not
/// issue login tickets or hold a software private key.
abstract final class QfrNativeWire {
  static const path = '/license/api/qfcore/native/v1';
  static const responseSchema = 'qfr.product-native.v1';
  // R8-02-PURPOSE-01 scheme B: identity-only ticket audience.
  static const audience = 'qfr.product-native.identity.v1';
  static final _id = RegExp(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$');
  static final _hash = RegExp(r'^[a-f0-9]{64}$');
  static final _base64 = RegExp(r'^[A-Za-z0-9_-]+$');

  static bool identifier(Object? value) =>
      value is String &&
      value != 'constructor' &&
      _id.matchAsPrefix(value)?.end == value.length;

  static bool hash(Object? value) =>
      value is String && value.length == 64 && _hash.hasMatch(value);

  static bool positive(Object? value) =>
      value is int && value > 0 && value <= 9007199254740991;

  static Uint8List body(String action, {String? after, String? deviceId}) {
    final value = <String, String>{'action': action};
    switch (action) {
      case 'identify':
        if (after != null || deviceId != null) throw const FormatException();
      case 'directory':
        if (deviceId != null || (after != null && !identifier(after))) {
          throw const FormatException();
        }
        if (after != null) value['after'] = after;
      case 'revalidate':
      case 'view':
        if (after != null || !identifier(deviceId)) {
          throw const FormatException();
        }
        value['deviceId'] = deviceId!;
      default:
        throw const FormatException();
    }
    return Uint8List.fromList(utf8.encode(jsonEncode(value)));
  }

  static const touchPaths = {
    '/license/api/qfcore/touch/v1/open',
    '/license/api/qfcore/touch/v1/close',
    '/license/api/qfcore/touch/v1/begin',
    '/license/api/qfcore/touch/v1/finish',
    '/license/api/qfcore/touch/v1/status',
  };

  static Uint8List requestMessage({
    required String origin,
    required String compactTicket,
    required Uint8List body,
    required String nonce,
    required int unixTime,
    String requestPath = path,
  }) {
    if (!hash(nonce) ||
        !positive(unixTime) ||
        (requestPath != path && !touchPaths.contains(requestPath))) {
      throw const FormatException();
    }
    final parts = [
      'qfr.native-request/1',
      origin,
      requestPath,
      'POST',
      sha256.convert(utf8.encode(compactTicket)).toString(),
      sha256.convert(body).toString(),
      nonce,
      '$unixTime',
      '',
    ];
    return Uint8List.fromList(utf8.encode(parts.join('\n')));
  }

  static String base64url(List<int> bytes) =>
      base64UrlEncode(bytes).replaceFirst(RegExp(r'=+$'), '');

  static Uint8List decodeBase64url(String input, {required int maximum}) {
    if (input.length > (maximum * 4 / 3).ceil() || !_base64.hasMatch(input)) {
      throw const FormatException();
    }
    final decoded = base64Url.decode(base64Url.normalize(input));
    if (decoded.length > maximum || base64url(decoded) != input) {
      throw const FormatException();
    }
    return decoded;
  }

  /// Android Keystore may supply ASN.1 DER SHA256withECDSA signatures. Accept
  /// only definite short, positive minimal P-256 r/s and normalize to IEEE-
  /// P1363. Reject truncation, redundant leading zeros and negative integers.
  static Uint8List p1363FromDer(Uint8List der) {
    if (der.length < 8 ||
        der.length > 72 ||
        der[0] != 0x30 ||
        der[1] != der.length - 2) {
      throw const FormatException('Invalid ECDSA proof encoding');
    }
    final fixed = Uint8List(64);
    var at = 2;
    for (final offset in [0, 32]) {
      if (at + 2 > der.length || der[at++] != 2) throw const FormatException();
      var count = der[at++];
      if (count < 1 || count > 33 || at + count > der.length) {
        throw const FormatException();
      }
      if (der[at] == 0 && count > 1) {
        if (der[at + 1] < 128) throw const FormatException();
        at++;
        count--;
      } else if (der[at] >= 128) {
        throw const FormatException();
      }
      if (count > 32 || der.sublist(at, at + count).every((n) => n == 0)) {
        throw const FormatException();
      }
      fixed.setRange(offset + 32 - count, offset + 32, der, at);
      at += count;
    }
    if (at != der.length) throw const FormatException();
    return fixed;
  }

  static bool isP256Spki(Uint8List publicKey) {
    const header = [
      0x30,
      0x59,
      0x30,
      0x13,
      0x06,
      0x07,
      0x2a,
      0x86,
      0x48,
      0xce,
      0x3d,
      0x02,
      0x01,
      0x06,
      0x08,
      0x2a,
      0x86,
      0x48,
      0xce,
      0x3d,
      0x03,
      0x01,
      0x07,
      0x03,
      0x42,
      0x00,
      0x04,
    ];
    return publicKey.length == 91 &&
        listEquals(publicKey.sublist(0, header.length), header);
  }

  static Map<String, dynamic> exact(Object? value, Set<String> fields) {
    if (value is! Map<String, dynamic> ||
        value.length != fields.length ||
        !fields.every(value.containsKey)) {
      throw const FormatException();
    }
    return value;
  }

  static Map<String, dynamic> ticketClaims(Uint8List raw) {
    final parsed = exact(jsonDecode(utf8.decode(raw)), const {
      'schema',
      'audience',
      'issuer',
      'deployment',
      'origin',
      'channel',
      'purpose',
      'application',
      'token_id',
      'session_hash',
      'account_id',
      'login_id',
      'login_generation',
      'issued_at_unix',
      'expires_at_unix',
      'proof_key',
    });
    final order = parsed.keys.toList()..sort();
    final canonical = utf8.encode(
      jsonEncode({for (final key in order) key: parsed[key]}),
    );
    if (!listEquals(raw, canonical)) throw const FormatException();
    return parsed;
  }
}
