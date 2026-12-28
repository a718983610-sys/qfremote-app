import 'dart:async';

import 'package:flutter/foundation.dart';

import '../core/license.dart';
import '../services/settings.dart';

/// id / 名称 / 深色 / 需要有效 Pro。顺序与 server/ext/theme-core.js 对齐。
const kThemeCatalog = <(String, String, bool, bool)>[
  ('classic', '经典黑白', false, false),
  ('mono-dark', '纯黑', true, false),
  ('paper', '纸白', false, false),
  ('graphite', '石墨灰', true, false),
  ('pro-black-gold', 'Pro 黑金', true, true),
  ('pro-gold-night', 'Pro 金夜', true, true),
  ('custom', 'Pro 自定义', true, true),
];

enum AppearanceSaveStatus { ready, saving, failed, temporary }

/// 仅管理本机外观，不授予会员资格、不代替服务端许可门。
/// 只接受当前 /me 的身份；既不读提交框账号，也不把权益写入本机缓存。
class ThemeSession extends ChangeNotifier {
  ThemeSession({
    required this.settings,
    required this.nowMs,
    required this.applyIcon,
  });

  final QfSettings? Function() settings;
  final int Function() nowMs;
  final Future<bool> Function(bool pro) applyIcon;

  String? _owner;
  String? _choice;
  bool _pro = false;
  int? _until;
  Timer? _expiry;
  bool _disposed = false;
  int _epoch = 0;
  int _request = 0;
  int _write = 0;
  AppearanceSaveStatus _saveStatus = AppearanceSaveStatus.ready;
  AppearanceSaveStatus get saveStatus => _saveStatus;
  bool? _icon;
  bool _applyingIcon = false;

  int get epoch => _epoch;
  bool get identified => _owner != null;
  bool get isPro => _pro && (_until == null || _until! > nowMs());

  (String, String, bool, bool)? get _entry {
    for (final item in kThemeCatalog) {
      if (_choice == item.$1) return item;
    }
    return null;
  }

  /// 到期只回退展示，不抹掉本人选择；同一人续期后可恢复。
  String get themeId {
    final t = _entry;
    if (t == null) return modePref == 'dark' ? 'mono-dark' : 'classic';
    return t.$4 && !isPro ? 'classic' : t.$1;
  }

  String? get modePref {
    final t = _entry;
    if (t != null) return t.$3 && (!t.$4 || isPro) ? 'dark' : 'light';
    final pref = _choice ?? settings()?.deviceThemePref;
    return switch (pref) {
      'dark' => 'dark',
      'light' || 'blue' => 'light',
      _ => null,
    };
  }

  int beginRead() => ++_request;

  /// 返回先后的顺序可能和发出顺序不同。退出或换号后旧响应一律作废。
  void receive(int request, LicenseMe? me, {bool authDead = false}) {
    if (_disposed || request != _request) return;
    if (authDead ||
        me?.forceLogout == true ||
        (me?.decision?.enforce == true && me?.decision?.allow != true)) {
      detach();
      return;
    }
    if (me == null) {
      // 短暂无网不等于账号失效，保留同一身份，但绝不延长已知期限。
      refresh();
      return;
    }
    final user = me.username?.trim();
    if (user == null || user.isEmpty) {
      detach();
      return;
    }
    if (user != _owner) {
      ++_epoch;
      _owner = user;
      final store = settings();
      final pending = store?.pendingAppearance(user);
      _choice = pending?.choice ?? store?.appearanceFor(user);
      _saveStatus = AppearanceSaveStatus.ready;
      if (pending != null) _watch(pending.result);
    }
    _pro = me.proActiveAt(nowMs());
    _until = _pro ? me.proUntilMs : null;
    _arm();
    _syncIcon();
    notifyListeners();
  }

  void detach() {
    if (_disposed) return;
    ++_request;
    ++_epoch;
    _owner = null;
    _saveStatus = AppearanceSaveStatus.ready;
    _choice = null;
    _pro = false;
    _until = null;
    _expiry?.cancel();
    _syncIcon();
    notifyListeners();
  }

  /// 回前台、服务器时钟偏移变化、菜单打开或提交时均同步复核。
  void refresh() {
    if (_disposed) return;
    final expired = _pro && !isPro;
    if (expired) {
      _pro = false;
      _until = null;
    }
    _arm();
    _syncIcon();
    if (expired) notifyListeners();
  }

  void _arm() {
    _expiry?.cancel();
    if (!_pro || _until == null) return;
    // 超长期权益分段复核，避免溢出和系统休眠造成的偏移。
    final wait = (_until! - nowMs()).clamp(0, Duration.millisecondsPerDay);
    _expiry = Timer(Duration(milliseconds: wait), refresh);
  }

  bool select(String id, {required int epoch}) {
    if (_disposed || epoch != _epoch || !identified) return false;
    refresh();
    if (!kThemeCatalog.any((t) => t.$1 == id && (!t.$4 || isPro))) return false;
    _save(id);
    return true;
  }

  void setMode(String value, {required int epoch}) {
    if (_disposed ||
        epoch != _epoch ||
        !const {'dark', 'light', 'system'}.contains(value)) {
      return;
    }
    _save(value);
  }

  void _save(String value) {
    _choice = value;
    final owner = _owner;
    final store = settings();
    if (owner == null || store == null) {
      ++_write;
      _saveStatus = AppearanceSaveStatus.temporary;
    } else {
      _watch(store.saveAppearance(owner, value));
    }
    notifyListeners();
  }

  void _watch(Future<bool> receipt) {
    final ticket = ++_write;
    final account = _epoch;
    _saveStatus = AppearanceSaveStatus.saving;
    unawaited(receipt.then((ok) {
      if (_disposed || ticket != _write || account != _epoch) return;
      _saveStatus = ok ? AppearanceSaveStatus.ready : AppearanceSaveStatus.failed;
      notifyListeners();
    }));
  }

  bool get canRetry => _saveStatus == AppearanceSaveStatus.failed &&
      identified && (_entry?.$4 != true || isPro);

  void retrySave({required int epoch}) {
    if (_disposed || epoch != _epoch || !canRetry) return;
    final choice = _choice;
    if (choice == null) return;
    if (_entry != null) {
      select(choice, epoch: epoch);
    } else {
      setMode(choice, epoch: epoch);
    }
  }

  /// 原生回执串行处理；上一次完成时如已换号，再补最新状态。
  /// 平台失败不冒充成功，下次刷新重试，不循环空打。
  void _syncIcon() {
    if (_applyingIcon || _disposed || _icon == _pro) return;
    _applyingIcon = true;
    final target = _pro;
    unawaited(() async {
      try {
        _icon = await applyIcon(target) ? target : null;
      } catch (_) {
        _icon = null;
      } finally {
        _applyingIcon = false;
        if (target != _pro) _syncIcon();
      }
    }());
  }

  @override
  void dispose() {
    _disposed = true;
    _expiry?.cancel();
    super.dispose();
  }
}
