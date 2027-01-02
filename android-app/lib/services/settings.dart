import 'package:shared_preferences/shared_preferences.dart';

/// 本地设置与计数（与 Windows 版 qf-settings.json 对应的键尽量同名）。
class QfSettings {
  static const _kTheme = 'theme'; // 'blue' | 'dark'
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
  static const _kKeepScreenOn = 'session_keep_screen_on';
  static const _kPendingGateRecheck = 'pending_gate_recheck';

  final SharedPreferences _prefs;
  QfSettings(this._prefs);

  static Future<QfSettings> load() async =>
      QfSettings(await SharedPreferences.getInstance());

  String get theme => _prefs.getString(_kTheme) ?? 'blue';

  /// 原始主题偏好：没手动选过时为 null（初始主题跟随系统深浅）。
  String? get themePref => _prefs.getString(_kTheme);

  /// 清除主题偏好（设置页选「跟随系统」时用，回到跟随系统口径）。
  Future<void> clearTheme() => _prefs.remove(_kTheme);
  Future<void> setTheme(String v) => _prefs.setString(_kTheme, v);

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

  bool get keepScreenOn => _prefs.getBool(_kKeepScreenOn) ?? true;
  Future<void> setKeepScreenOn(bool v) => _prefs.setBool(_kKeepScreenOn, v);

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
