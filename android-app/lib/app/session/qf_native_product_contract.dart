import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';

import '../../core/constants.dart';
import 'qf_native_touch5.dart';

const qfrNativeSchema = 'qfr.product-session.v1';
const qfrNativeCapability = 'qfr.readonly.rgba.v1';
const qfrNativeFrameMime = 'application/vnd.qfr.view-rgba.v1';

final _identifier = RegExp(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$');
final _sha256 = RegExp(r'^[a-f0-9]{64}$');

bool _validId(String value) =>
    _identifier.matchAsPrefix(value)?.end == value.length &&
    value != 'constructor';

/// Provisioned only by app composition using approved build inputs. The
/// official application currently supplies no binding and cannot be enabled
/// by a deep link, DOM Javascript, ordinary preferences, or a browser login.
@immutable
final class QfrNativeProductBinding {
  const QfrNativeProductBinding({
    required this.origin,
    required this.gateway,
    required this.authority,
    required this.webAssetSha256,
    required this.markerSha256,
    required this.port,
    this.bindTouch,
  });

  final String origin;
  final String gateway;
  final String authority;
  final String webAssetSha256;
  final String markerSha256;
  final QfrNativeProductPort port;

  /// The trusted native compositor must bind a real, independently authorized
  /// control session to this exact open request. Default is no control.
  final ({QfrTouchScope scope, QfrTouchPort port})? Function(
    QfrNativeOpen open,
  )?
  bindTouch;

  bool get configured =>
      allowsOrigin(origin) &&
      _validId(gateway) &&
      _validId(authority) &&
      webAssetSha256.length == 64 &&
      _sha256.hasMatch(webAssetSha256) &&
      markerSha256.length == 64 &&
      _sha256.hasMatch(markerSha256);

  /// Production still accepts exactly the official HTTPS origin. The explicit
  /// debug-only test define allows the repository's true local TLS fixture
  /// without embedding a loopback URL in this source file. The host is compared
  /// as a parsed URI field, not as a scheme-prefixed literal.
  static bool allowsOrigin(String value) {
    if (value == kServerOrigin) return true;
    if (!kDebugMode ||
        !const bool.fromEnvironment('QFR_NATIVE_ISOLATED_WIRE_TEST')) {
      return false;
    }
    final parsed = Uri.tryParse(value);
    if (parsed == null || parsed.scheme != 'https') return false;
    if (parsed.host != '127.0.0.1') return false;
    if (!parsed.hasPort || parsed.port < 1 || parsed.port > 65535) {
      return false;
    }
    if (parsed.userInfo.isNotEmpty ||
        parsed.path.isNotEmpty ||
        parsed.query.isNotEmpty ||
        parsed.fragment.isNotEmpty) {
      return false;
    }
    return parsed.origin == value;
  }

  QfrNativeChallenge challenge() {
    if (!configured) throw StateError('Product pairing unavailable');
    return QfrNativeChallenge._(origin, QfrNativeChallenge.randomNonce());
  }

  bool acceptsMarker(QfrNativeChallenge request, QfrNativeMarker reply) {
    if (!configured ||
        request.origin != origin ||
        reply.origin != origin ||
        reply.nonce != request.nonce ||
        reply.bytes.length > 4096 ||
        sha256.convert(reply.bytes).toString() != markerSha256) {
      return false;
    }
    try {
      final value = jsonDecode(utf8.decode(reply.bytes));
      return value is Map<String, dynamic> &&
          value.length == 5 &&
          value['schema'] == qfrNativeSchema &&
          value['capability'] == qfrNativeCapability &&
          value['gateway'] == gateway &&
          value['authority'] == authority &&
          value['assetSha256'] == webAssetSha256;
    } catch (_) {
      return false;
    }
  }

  bool sameLiveLogin(QfrNativeLogin login) {
    final remaining = login.expiresAt.difference(DateTime.now());
    return configured &&
        login.origin == origin &&
        login.gateway == gateway &&
        login.authority == authority &&
        login.generation > 0 &&
        remaining > Duration.zero &&
        remaining <= const Duration(minutes: 5);
  }
}

@immutable
final class QfrNativeChallenge {
  const QfrNativeChallenge._(this.origin, this.nonce);
  static String randomNonce() {
    final secure = Random.secure();
    return List.generate(
      32,
      (_) => secure.nextInt(256).toRadixString(16).padLeft(2, '0'),
      growable: false,
    ).join();
  }

  final String origin;
  final String nonce;
}

@immutable
final class QfrNativeMarker {
  const QfrNativeMarker({
    required this.origin,
    required this.nonce,
    required this.bytes,
  });

  final String origin;
  final String nonce;
  final List<int> bytes;
}

@immutable
final class QfrNativeLogin {
  const QfrNativeLogin({
    required this.origin,
    required this.gateway,
    required this.authority,
    required this.nonce,
    required this.account,
    required this.generation,
    required this.expiresAt,
  });

  final String origin;
  final String gateway;
  final String authority;
  final String nonce;

  /// Opaque, process-local native authority lease. Not a browser cookie or an
  /// authenticator; nothing in this shell serializes this object or the nonce.
  final Object account;
  final int generation;
  final DateTime expiresAt;
}

@immutable
final class QfrNativeDevice {
  const QfrNativeDevice({
    required this.id,
    required this.label,
    required this.binding,
    required this.access,
  });
  final String id;
  final String label;
  final int binding;
  final int access;

  bool get valid =>
      _validId(id) &&
      label.isNotEmpty &&
      label.length <= 128 &&
      label.trim() == label &&
      !label.contains(
        RegExp(r'[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]'),
      ) &&
      binding > 0 &&
      access > 0;

  bool sameScope(QfrNativeDevice other) =>
      id == other.id && binding == other.binding && access == other.access;
}

@immutable
final class QfrNativeDirectory {
  const QfrNativeDirectory({
    required this.login,
    required this.nonce,
    required this.devices,
    this.nextAfter,
  });
  final QfrNativeLogin login;
  final String nonce;
  final List<QfrNativeDevice> devices;
  final String? nextAfter;
}

@immutable
final class QfrNativeOpen {
  const QfrNativeOpen({
    required this.challenge,
    required this.login,
    required this.device,
    this.continuity,
  });
  final QfrNativeChallenge challenge;
  final QfrNativeLogin login;
  final QfrNativeDevice device;

  /// Opaque, adapter-owned, origin/scope-bound and single-use. Software native
  /// v1 uses a local intention to reconnect, not a server proof or resumption
  /// credential. This handle itself never crosses a process or credential store.
  final Object? continuity;
}

@immutable
final class QfrNativeLease {
  const QfrNativeLease({
    required this.login,
    required this.nonce,
    required this.device,
    required this.origin,
    required this.mime,
    required this.bytes,
    this.continuity,
  });
  final QfrNativeLogin login;
  final String nonce;
  final QfrNativeDevice device;
  final String origin;
  final String mime;
  final Stream<List<int>> bytes;
  final Object? continuity;
}

/// Authenticated native adapter boundary. Composition must provide a native
/// authority transport using system TLS, exact pinned origin and no redirects,
/// obtain fresh sign-in in its own store, independently authorize every view,
/// and abort/revoke promptly. Do not construct this port from arbitrary URLs
/// or browser cookies. The existing 1728 browser endpoint is not this port.
abstract interface class QfrNativeProductPort {
  Future<QfrNativeMarker> probe(QfrNativeChallenge challenge);
  Future<QfrNativeLogin> freshLogin(QfrNativeChallenge challenge);
  Future<QfrNativeDirectory> directory(
    QfrNativeChallenge challenge,
    QfrNativeLogin signedIn, {
    String? after,
  });
  Future<QfrNativeLease> open(QfrNativeOpen request);
  void stop(QfrNativeOpen active, {required bool preserveContinuity});
  void logout(QfrNativeLogin login);
}

@immutable
final class QfrNativeFrame {
  const QfrNativeFrame(this.width, this.height, this.pixels);
  final int width;
  final int height;
  final Uint8List pixels;
}

abstract final class QfrNativeFrames {
  static const _maxPixelBytes = 960 * 540 * 4;

  /// Downstream asyncMap pauses while Flutter decodes a picture. Continue
  /// validating the stream, retaining only the newest *complete* replacement
  /// RGBA image. Delta codecs must not use this queue.
  static Stream<QfrNativeFrame> forDisplay(Stream<List<int>> bytes) {
    late final StreamController<QfrNativeFrame> output;
    StreamSubscription<QfrNativeFrame>? source;
    QfrNativeFrame? latest;
    var ended = false;
    var cancelled = false;

    void drain() {
      if (cancelled || output.isClosed || output.isPaused) return;
      final next = latest;
      if (next != null) {
        latest = null;
        output.add(next);
      }
      if (ended && !output.isClosed) unawaited(output.close());
    }

    output = StreamController<QfrNativeFrame>(
      sync: true,
      onListen: () {
        source = parse(bytes).listen(
          (frame) {
            latest = frame;
            drain();
          },
          onError: (Object error, StackTrace stack) {
            latest = null;
            if (cancelled) return;
            output.addError(error, stack);
            unawaited(output.close());
          },
          onDone: () {
            ended = true;
            drain();
          },
          cancelOnError: true,
        );
      },
      onResume: drain,
      onCancel: () {
        cancelled = true;
        latest = null;
        return source?.cancel();
      },
    );
    return output.stream;
  }

  /// Existing QFV1 payload framing, not a new network endpoint. The reader
  /// handles fragmented/coalesced packets but bounds each chunk and receipt.
  static Stream<QfrNativeFrame> parse(Stream<List<int>> bytes) async* {
    final incoming = StreamIterator(bytes);
    var current = const <int>[];
    var position = 0;
    var lastSequence = 0;

    Future<Uint8List?> take(int length, {bool allowEof = false}) async {
      final result = Uint8List(length);
      var used = 0;
      while (used < length) {
        if (position == current.length) {
          if (!await incoming.moveNext()) {
            if (allowEof && used == 0) return null;
            throw const FormatException('Truncated view record');
          }
          current = incoming.current;
          position = 0;
          if (current.length > _maxPixelBytes + 20) {
            throw const FormatException('Invalid view chunk size');
          }
          continue;
        }
        final count = min(length - used, current.length - position);
        result.setRange(used, used + count, current, position);
        position += count;
        used += count;
      }
      return result;
    }

    try {
      for (;;) {
        final header = await take(20, allowEof: true);
        if (header == null) return;
        final metadata = ByteData.sublistView(header);
        final sequence = metadata.getUint64(4);
        final width = metadata.getUint32(12);
        final height = metadata.getUint32(16);
        if (metadata.getUint32(0) != 0x51465631 ||
            sequence <= lastSequence ||
            sequence > 9007199254740991 ||
            width < 1 ||
            width > 960 ||
            height < 1 ||
            height > 540) {
          throw const FormatException('Invalid view frame');
        }
        final pixels = await take(width * height * 4);
        lastSequence = sequence;
        yield QfrNativeFrame(width, height, pixels!);
      }
    } finally {
      await incoming.cancel();
    }
  }
}
