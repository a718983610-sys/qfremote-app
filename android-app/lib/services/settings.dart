import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 本地设置与计数（与 Windows 版 qf-settings.json 对应的键尽量同名）。
class QfSettings {
  static const _kTheme = 'theme'; // 'light' | 'dark'（旧 'blue' 读兼容，见 theme.dart）
  static const _kPendingUpdate = 'pending_update_version';
  static const _kOfflineCount = 'stats_offline_count';
  static const _kWatchdogReconnects = 'stats_watchdog_reconnects';

  // 2.3.0 登录三件：两个勾选的上次选择（只存选择本身，账号密码与会话 cookie
  // 一律走 Keystore 加密存储，见 credential_store.dart，绝不落到这里的明文区），
  // 以及「凭据静默登录失败过」的拦截标记（防旧密码反复自动提交撞冻结）。
  static const _kRememberDevice = 'auth_remember_device';
  static const _kRememberPassword = 'auth_remember_password';
  static const _kCredentialBlocked = 'auth_credential_blocked';

  // QF-02（3.0.0 中组）：上次登录成功的用户名（控制台用户名，登录
  // 成功时写、手动退出／凭据被拒时清）。冷启恢复快照时调用方以此作为
  // 当前账号的第三路来源（许可门用户名、已存凭据之后），让「记住此
  // 设备」用户（无已存凭据）在冷启时也能给出账号、走账号一致校验。
  static const _kLastUsername = 'auth_last_username';

  // 2.4.5 B9：远程控制时屏幕常亮（默认开）；B16：弱网放行后待复核标记
  // （进控制台后网络恢复时立即重跑更新门）。
  static final _screenPreferences = Expando<KeepScreenPreference>();
  static const _kPendingGateRecheck = 'pending_gate_recheck';

  final SharedPreferences _prefs;
  QfSettings(this._prefs);

  static Future<QfSettings> load() async =>
      QfSettings(await SharedPreferences.getInstance());

  String get theme => _prefs.getString(_kTheme) ?? 'light';

  /// 原始主题偏好：没手动选过时为 null（初始主题跟随系统深浅）。
  String? get themePref => _prefs.getString(_kTheme);

  /// 清除主题偏好（设置页选「跟随系统」时用，回到跟随系统口径）。
  Future<void> clearTheme() => _prefs.remove(_kTheme);
  Future<void> setTheme(String v) => _prefs.setString(_kTheme, v);

  // 旧版 theme_id 没有身份，且选目录时会覆盖 theme。不能将这对旧值
  // 归给下一个登录者。仅兼容无目录时原有的手动设备深浅设置。
  String? get deviceThemePref {
    final pref = _prefs.get(_kTheme);
    return !_prefs.containsKey('theme_id') && pref is String ? pref : null;
  }

  String _appearanceKey(String owner) =>
      'appearance_v2.${sha256.convert(utf8.encode(owner))}';

  // 插件会先写进程缓存、再等平台回执。相同实例的所有读者共用已确认值；
  // 只隔离外观键，不用全局 reload 覆盖其他正在写入的设置。
  static final _appearances = Expando<Map<String, _AppearanceWrites>>();

  _AppearanceWrites _appearance(String owner) {
    final key = _appearanceKey(owner);
    final records = _appearances[_prefs] ??= {};
    return records.putIfAbsent(key, () => _AppearanceWrites(_prefs, key));
  }

  String? appearanceFor(String owner) => _appearance(owner).confirmed;

  ({String choice, Future<bool> result})? pendingAppearance(String owner) =>
      _appearance(owner).pending;

  // 只存单个目录 id 或手动模式，不落盘姓名、会员或到期时间。
  Future<bool> saveAppearance(String owner, String choice) =>
      _appearance(owner).save(choice);

  String? get pendingUpdateVersion => _prefs.getString(_kPendingUpdate);
  Future<void> setPendingUpdateVersion(String? v) async {
    if (v == null) {
      await _prefs.remove(_kPendingUpdate);
    } else {
      await _prefs.setString(_kPendingUpdate, v);
    }
  }

  int get offlineCount => _prefs.getInt(_kOfflineCount) ?? 0;
  Future<void> incOfflineCount() =>
      _prefs.setInt(_kOfflineCount, offlineCount + 1);

  int get watchdogReconnects => _prefs.getInt(_kWatchdogReconnects) ?? 0;
  Future<void> incWatchdogReconnects() =>
      _prefs.setInt(_kWatchdogReconnects, watchdogReconnects + 1);

  bool get rememberDevice => _prefs.getBool(_kRememberDevice) ?? false;
  Future<void> _saveRememberFlag(String key, bool enabled) async {
    try {
      if (await _prefs.setBool(key, enabled)) return;
    } catch (_) {}
    // SharedPreferences updates its cache before platform confirmation.
    // Never retain an unconfirmed opt-in, even in the in-process cache.
    if (enabled) {
      try { await _prefs.setBool(key, false); } catch (_) {}
    }
    throw StateError('Login preference write failed');
  }

  Future<void> setRememberDevice(bool v) => _saveRememberFlag(_kRememberDevice, v);

  String? get lastUsername => _prefs.getString(_kLastUsername);
  Future<void> setLastUsername(String? v) async {
    if (v == null || v.isEmpty) {
      await _prefs.remove(_kLastUsername);
    } else {
      await _prefs.setString(_kLastUsername, v);
    }
  }

  bool get rememberPassword => _prefs.getBool(_kRememberPassword) ?? false;
  Future<void> setRememberPassword(bool v) =>
      _saveRememberFlag(_kRememberPassword, v);

  bool get credentialBlocked => _prefs.getBool(_kCredentialBlocked) ?? false;
  Future<void> setCredentialBlocked(bool v) =>
      _prefs.setBool(_kCredentialBlocked, v);

  // 设备级 UI 偏好，只保存两端停靠位和相对高度；不关联用户、设备或会话。
  static const _kToolDock = 'session_tool_dock_v1';
  ({bool right, double fraction}) get sessionToolDock {
    const fallback = (right: true, fraction: .36);
    final raw = _prefs.get(_kToolDock);
    if (raw is! String) return fallback;
    final parts = raw.split(':');
    if (parts.length != 2 || !const {'L', 'R'}.contains(parts[0])) {
      return fallback;
    }
    final y = double.tryParse(parts[1]);
    if (y == null || !y.isFinite || y < 0 || y > 1) return fallback;
    return (right: parts[0] == 'R', fraction: y);
  }

  Future<void> setSessionToolDock(bool right, double fraction) async {
    if (!fraction.isFinite) return;
    final y = fraction.clamp(0.0, 1.0).toStringAsFixed(4);
    await _prefs.setString(_kToolDock, "${right ? 'R' : 'L'}:$y");
  }

  // 同一个插件实例共用一份已确认值，关闭设置页、重新 load 都不会读到预写值。
  KeepScreenPreference get screenPreference =>
      _screenPreferences[_prefs] ??= KeepScreenPreference._(_prefs);
  bool get keepScreenOn => screenPreference.enabled;
  Future<bool> setKeepScreenOn(bool v) => screenPreference.save(v);

  bool get pendingGateRecheck => _prefs.getBool(_kPendingGateRecheck) ?? false;
  Future<void> setPendingGateRecheck(bool v) =>
      _prefs.setBool(_kPendingGateRecheck, v);

  /// 手动退出账号：登录相关的选择与标记一次清干净（与凭据存储的 clearAll 配套）。
  Future<void> clearAuthPrefs() async {
    final cleared = await Future.wait([
      _prefs.remove(_kRememberDevice),
      _prefs.remove(_kRememberPassword),
      _prefs.remove(_kCredentialBlocked),
      _prefs.remove(_kLastUsername),
    ]);
    if (cleared.contains(false)) throw StateError('Login preference cleanup failed');
  }
}

/// 同一账号串行落盘，避免慢写覆盖后选的主题；不同账号互不等待。
class _AppearanceWrites {
  _AppearanceWrites(this.prefs, this.key) {
    final prior = prefs.get(key);
    if (prior is String) confirmed = prior;
  }

  final SharedPreferences prefs;
  final String key;
  String? confirmed;
  ({String choice, Future<bool> result})? pending;

  Future<bool> save(String choice) {
    final previous = pending?.result;
    Future<bool> write() async {
      if (previous != null) await previous;
      try {
        if (await prefs.setString(key, choice)) {
          confirmed = choice;
          return true;
        }
      } catch (_) {
        // 拒写和异常都不能把插件的预写值当作下次登录的偏好。
      }
      return false;
    }

    final result = write();
    pending = (choice: choice, result: result);
    unawaited(result.then((_) {
      if (identical(pending?.result, result)) pending = null;
    }));
    return result;
  }
}

enum ScreenSaveStatus { ready, saving, failed }

/// SharedPreferences 在平台确认前已改写缓存，失败也不回滚。这里只跟踪
/// 常亮开关，不能用全局 reload 覆盖其他设置正在进行的写入。
class KeepScreenPreference extends ChangeNotifier {
  static const _key = 'session_keep_screen_on';
  final SharedPreferences _prefs;
  KeepScreenPreference._(this._prefs) : _enabled = _prefs.get(_key) != false;

  bool _enabled;
  bool get enabled => _enabled;
  ScreenSaveStatus _status = ScreenSaveStatus.ready;
  ScreenSaveStatus get status => _status;

  Future<bool> save(bool value) async {
    if (_status == ScreenSaveStatus.saving || value == _enabled) return false;
    _status = ScreenSaveStatus.saving;
    notifyListeners();
    var saved = false;
    try {
      saved = await _prefs.setBool(_key, value);
    } catch (_) {
      // 平台异常与明确拒绝一样：保留已确认值，允许用户重试。
    }
    if (saved) _enabled = value;
    _status = saved ? ScreenSaveStatus.ready : ScreenSaveStatus.failed;
    notifyListeners();
    return saved;
  }
}
