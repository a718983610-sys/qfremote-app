import 'dart:async';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../core/auth_lifetime.dart';
import '../core/session_recovery.dart';

/// 安全键值存储的最小面（凭据存储只用读/写/删三件），供单测换内存实现。
abstract class SecureKvStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

/// 生产实现：flutter_secure_storage —— 安卓端走 Android Keystore 体系：
/// 数据用 AES-GCM 加密，加密密钥用 RSA-OAEP 包裹、密钥本体由系统
/// Keystore 保管，密文落在应用私有的 SharedPreferences 里。
///
/// 安全口径（如实，不夸大）：密钥不出 Keystore、磁盘上没有明文；但本机在
/// 已解锁状态下，本应用自己能解出明文使用——这是「记住密码」能自动回填的
/// 前提。手机丢失且锁屏密码被破、或手机被植入恶意软件时，这层保护挡不住；
/// 它防的是「数据文件被拷走后离线读出明文」这一类情况。
class FlutterSecureKvStore implements SecureKvStore {
  final FlutterSecureStorage _storage;

  FlutterSecureKvStore([FlutterSecureStorage? storage])
    : _storage =
          storage ?? const FlutterSecureStorage(aOptions: AndroidOptions());

  @override
  Future<String?> read(String key) => _storage.read(key: key);

  @override
  Future<void> write(String key, String value) =>
      _storage.write(key: key, value: value);

  @override
  Future<void> delete(String key) => _storage.delete(key: key);
}

/// 内存实现：只供单元测试，进程退出即没，不落盘。
class MemorySecureKvStore implements SecureKvStore {
  final Map<String, String> map = {};

  @override
  Future<String?> read(String key) async => map[key];

  @override
  Future<void> write(String key, String value) async {
    map[key] = value;
  }

  @override
  Future<void> delete(String key) async {
    map.remove(key);
  }
}

/// 一组已保存的账号密码。
class SavedCredentials {
  final String username;
  final String password;
  const SavedCredentials({required this.username, required this.password});
}

/// 凭据与会话快照的加密落盘（2.3.0 需求 1+2 的存储层）。
///
/// 只存三样，全部经 SecureKvStore（生产为 Keystore 加密），绝不进
/// SharedPreferences 明文区：
/// - 账号、密码：仅当用户在登录处勾了「记住账号密码」并提交后才写；
///   未勾选一次都不写；提交时没勾就清掉旧的。
/// - 会话快照：勾过「记住此设备」后，登录成功时
///   摘存，供掉登录时先行恢复。
/// 手动退出账号时 clearAll 一次清干净（三样全清）。
class CredentialStore {
  /// 2.4.5 B22：凭据一次写——账号密码合并成一个 JSON 值写单个 key
  /// （qf_saved_creds），读时整体解析，缺任一字段按无存处理；两次写
  /// 之间崩溃不再留半截凭据。旧版两个分开的 key（qf_saved_username /
  /// qf_saved_password）只作读兼容，写/清时一并处理。
  static const _kCreds = 'qf_saved_creds';
  static const _kUsername = 'qf_saved_username';
  static const _kPassword = 'qf_saved_password';
  static const _kSession = 'qf_session_snapshot';
  static const _kManualLogout = 'qf_manual_logout';
  static const _credentials = 1;
  static const _session = 2;
  static const _both = _credentials | _session;
  static const _legacy = [_kUsername, _kPassword];
  final _operations = AuthOperations();
  final SecureKvStore _kv;

  CredentialStore([SecureKvStore? kv]) : _kv = kv ?? FlutterSecureKvStore();

  // A surviving key must stay unusable even if the other kind of data is
  // saved for a new login. '1' is the full logout marker used by older builds.
  Future<int> _disabled() async => switch (await _kv.read(_kManualLogout)) {
    null => 0,
    'credentials' => _credentials,
    'session' => _session,
    _ => _both,
  };

  Future<bool> _setDisabled(int mask) async {
    if (mask == 0) return _delete(_kManualLogout);
    try {
      await _kv.write(_kManualLogout, switch (mask) {
        _credentials => 'credentials',
        _session => 'session',
        _ => '1',
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<bool> _delete(String key) async {
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        await _kv.delete(key);
        return true;
      } catch (_) {
        if (attempt < 2) {
          await Future<void>.delayed(const Duration(milliseconds: 50));
        }
      }
    }
    return false;
  }

  Future<bool> _erase(int mask) async {
    final outcomes = await Future.wait([
      if (mask & _credentials != 0)
        for (final key in [_kCreds, ..._legacy]) _delete(key),
      if (mask & _session != 0) _delete(_kSession),
    ]);
    return outcomes.every((ok) => ok);
  }

  Future<bool> _clear(int mask) async {
    // Persist the user's choice before the first destructive operation.
    // A marker I/O failure must not skip cleaning any individual key.
    int? old;
    try {
      old = mask == _both ? _both : await _disabled();
    } catch (_) {}
    final marked = old != null && await _setDisabled(old | mask);
    final clean = await _erase(mask);
    if (!clean || !marked) return false;
    if (mask == _both) return true;
    // A full logout survives opportunistic cleanup until an explicit save.
    return old == _both || await _setDisabled(old & ~mask);
  }

  Future<void> _save(int kind, String key, String value) async {
    final disabled = await _disabled();
    await _kv.write(key, value);
    if (kind == _credentials) await Future.wait(_legacy.map(_delete));
    if (disabled & kind == 0) return;
    var remaining = disabled & ~kind;
    if (remaining != 0 && await _erase(remaining)) remaining = 0;
    if (!await _setDisabled(remaining)) {
      throw StateError('Could not enable saved login');
    }
  }

  Future<void> saveCredentials(String username, String password) {
    if (username.isEmpty || password.isEmpty) {
      return Future.error(ArgumentError('Empty login'));
    }
    return _operations.run(
      () => _save(
        _credentials,
        _kCreds,
        jsonEncode({'username': username, 'password': password}),
      ),
    );
  }

  Future<void> saveSession(SessionSnapshot snapshot) =>
      _operations.run(() => _save(_session, _kSession, snapshot.toJson()));

  Future<SavedCredentials?> _readCredentials() async {
    final raw = await _kv.read(_kCreds);
    if (raw != null && raw.isNotEmpty) {
      try {
        final v = jsonDecode(raw);
        if (v is Map<String, dynamic>) {
          final u = v['username'];
          final p = v['password'];
          if (u is String && u.isNotEmpty && p is String && p.isNotEmpty) {
            await Future.wait(_legacy.map(_delete));
            return SavedCredentials(username: u, password: p);
          }
        }
      } on FormatException {
        // Older builds may still have both legacy fields.
      }
    }
    final u = await _kv.read(_kUsername);
    final p = await _kv.read(_kPassword);
    if (u == null || u.isEmpty || p == null || p.isEmpty) return null;
    return SavedCredentials(username: u, password: p);
  }

  Future<SessionSnapshot?> _readSession() async {
    final raw = await _kv.read(_kSession);
    if (raw == null || raw.isEmpty) return null;
    return SessionSnapshot.fromJson(raw);
  }

  Future<SavedCredentials?> loadCredentials() => _operations.run(() async {
    if (await _disabled() & _credentials == 0) return _readCredentials();
    await _erase(_credentials);
    return null;
  });

  Future<SessionSnapshot?> loadSession() => _operations.run(() async {
    if (await _disabled() & _session == 0) return _readSession();
    await _erase(_session);
    return null;
  });

  /// Read only the explicitly permitted data. Disabled fields are never read,
  /// even when the previous shutdown left old values on disk.
  Future<
    ({SavedCredentials? credentials, SessionSnapshot? session, bool clean})
  >
  restore({
    required bool rememberDevice,
    required bool rememberPassword,
    required bool blocked,
    String? account,
  }) => _operations.run(() async {
    final denied = blocked
        ? _both
        : (rememberPassword ? 0 : _credentials) |
              (rememberDevice ? 0 : _session);
    if (denied == _both) {
      return (credentials: null, session: null, clean: await _clear(_both));
    }
    final disabled = await _disabled();
    final mask = disabled | denied;
    final (creds, snap, clean) = await (
      mask & _credentials == 0
          ? _readCredentials()
          : Future<SavedCredentials?>.value(),
      mask & _session == 0 ? _readSession() : Future<SessionSnapshot?>.value(),
      _erase(mask),
    ).wait;
    if (!clean && mask != disabled) await _setDisabled(mask);
    final known = account?.trim();
    final passwordMatches =
        known == null || known.isEmpty || known == creds?.username;
    final expected = (known == null || known.isEmpty) ? creds?.username : known;
    return (
      credentials: passwordMatches ? creds : null,
      session: expected == null || snap?.accountId == expected ? snap : null,
      clean: clean,
    );
  });

  Future<bool> clearCredentials() =>
      _operations.run(() => _clear(_credentials));
  Future<bool> clearSession() => _operations.run(() => _clear(_session));
  Future<bool> clearAll() => _operations.run(() => _clear(_both));
}
