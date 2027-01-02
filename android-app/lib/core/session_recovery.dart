import 'dart:convert';

/// 会话快照的有效期：与服务端「记住此设备」30 天持久会话同一口径。
const Duration kSessionLifetime = Duration(days: 30);

/// 控制台会话快照：登录成功后从 WebView 的 CookieManager 摘下的会话 cookie
/// （xid / xid.sig / qfrem），连同摘取时间一起加密落盘（见 CredentialStore）。
/// 掉登录时先把它塞回 CookieManager 再刷新页面——服务端认这组签名 cookie，
/// 认得回就直接回控制台，不用再输密码。
///
/// QF-02（3.0.0 中组）：快照绑账号。快照存摘取时当前登录账号
/// （[accountId]，即控制台用户名）；[isFresh] 收到调用方传来的当前账号
/// [expectedAccount] 时必须一致才算新鲜——共用设备上 A 的快照绝不能在
/// B 的账号上下文里被恢复。另要求签名 cookie xid.sig 在场：只有 xid
/// 没有 xid.sig 的快照不新鲜（服务端认的是签名 cookie 组，缺签名的
/// 快照塞回去也认不回）。严格档：调用方给不出当前账号（expectedAccount
/// 为 null/空）时一律不新鲜——账号未知就不能证明快照属于当前使用者，
/// 退回凭据登录；冷启时调用方从已存凭据／许可门／上次登录名（settings
/// lastUsername，登录成功时持久化）三路解析账号，正常单用户设备上
/// 必有一路能给出，不影响「记住此设备」免密恢复。旧版无账号字段的
/// 快照视为未绑定：任何情况下都不新鲜，下次登录成功即被带账号的
/// 新快照覆盖。
class SessionSnapshot {
  final Map<String, String> cookies;
  final DateTime savedAt;

  /// 摘取时当前登录账号（控制台用户名）；旧版快照无此字段时为 null。
  final String? accountId;

  const SessionSnapshot({
    required this.cookies,
    required this.savedAt,
    this.accountId,
    this.cookieExpiry,
  });

  /// Never extend the lifetime of an existing session on a heartbeat.
  /// The shorter of the browser's actual expiry and the local limit wins.
  final DateTime? cookieExpiry;

  DateTime get expiresAt {
    final limit = savedAt.add(kSessionLifetime);
    final expiry = cookieExpiry;
    return expiry != null && expiry.isBefore(limit) ? expiry : limit;
  }

  /// Capture only a complete signed pair from a single browser read. A
  /// partial or ambiguous sample must not overwrite the last usable pair.
  static SessionSnapshot? capture({
    required DateTime now,
    required String? account,
    required Iterable<({String name, String value, int? expires})> cookies,
    SessionSnapshot? previous,
  }) {
    if (account == null || account.trim().isEmpty) return null;
    final fields = <String, String>{};
    DateTime? expiry;
    for (final cookie in cookies) {
      if (!const {'xid', 'xid.sig', 'qfrem'}.contains(cookie.name)) continue;
      if (cookie.value.isEmpty) continue;
      final prior = fields[cookie.name];
      if (prior != null && prior != cookie.value) return null;
      fields[cookie.name] = cookie.value;
      final ms = cookie.expires;
      if (ms != null && ms > 0 && cookie.name != 'qfrem') {
        if (ms > 8640000000000000) return null;
        final date = DateTime.fromMillisecondsSinceEpoch(ms);
        if (!date.isAfter(now)) return null;
        if (expiry == null || date.isBefore(expiry)) expiry = date;
      }
    }
    if (fields['xid'] == null || fields['xid.sig'] == null) return null;
    var issued = now;
    if (previous != null && previous.cookies['xid'] == fields['xid']) {
      if (previous.accountId != account) return null;
      issued = previous.savedAt;
      final originalExpiry = previous.cookieExpiry;
      if (originalExpiry != null &&
          (expiry == null || originalExpiry.isBefore(expiry))) {
        expiry = originalExpiry;
      }
      if (fields.length == previous.cookies.length &&
          fields.entries.every((e) => previous.cookies[e.key] == e.value) &&
          expiry == originalExpiry) {
        return previous;
      }
    }
    return SessionSnapshot(
      cookies: fields,
      savedAt: issued,
      accountId: account,
      cookieExpiry: expiry,
    );
  }

  /// 还新鲜：有会话 cookie（含签名 xid.sig）、没超过 30 天、时间没倒流
  /// （改系统时间防误判，留 5 分钟宽限）、账号一致（见类注释）。
  /// [serverNow] 为服务端时间（预检回包带 serverTime 时以服务端时间
  /// 为准，B22：本地时钟只作兜底）。[expectedAccount] 为调用方已知的
  /// 当前账号（已存凭据用户名、许可门认到的用户名或上次登录名），
  /// 不知道时传 null——严格档下直接不新鲜（fail-closed）。
  bool isFresh(DateTime now, {DateTime? serverNow, String? expectedAccount}) {
    final ref = serverNow ?? now;
    if (cookies.isEmpty || (cookies['xid'] ?? '').isEmpty) return false;
    if ((cookies['xid.sig'] ?? '').isEmpty) return false;
    if (expectedAccount == null || expectedAccount.isEmpty) {
      // QF-02 严格档：账号未知时无法证明快照属于当前使用者，不恢复。
      return false;
    }
    // 快照有账号：必须与当前账号一致；快照没账号（旧版）：不新鲜。
    if (accountId == null ||
        accountId!.isEmpty ||
        accountId != expectedAccount) {
      return false;
    }
    if (savedAt.isAfter(ref.add(const Duration(minutes: 5)))) return false;
    return ref.isBefore(expiresAt);
  }

  String toJson() => jsonEncode({
    'cookies': cookies,
    'savedAt': savedAt.millisecondsSinceEpoch,
    if (cookieExpiry != null) 'expiresAt': cookieExpiry!.millisecondsSinceEpoch,
    if (accountId != null && accountId!.isNotEmpty) 'account': accountId,
  });

  /// 宽容解析：格式不对一律返回 null（按没有快照处理，不许猜）。
  static SessionSnapshot? fromJson(String raw) {
    try {
      final v = jsonDecode(raw);
      if (v is! Map<String, dynamic>) return null;
      final c = v['cookies'];
      final t = v['savedAt'];
      if (c is! Map<String, dynamic> || t is! int) return null;
      final cookies = <String, String>{};
      for (final e in c.entries) {
        if (e.value is String && (e.value as String).isNotEmpty) {
          cookies[e.key] = e.value as String;
        }
      }
      if (cookies.isEmpty) return null;
      final account = v['account'];
      final expiry = v['expiresAt'];
      if (expiry != null && expiry is! int) return null;
      return SessionSnapshot(
        cookies: cookies,
        savedAt: DateTime.fromMillisecondsSinceEpoch(t),
        cookieExpiry: expiry is int
            ? DateTime.fromMillisecondsSinceEpoch(expiry)
            : null,
        accountId: account is String && account.isNotEmpty ? account : null,
      );
    } catch (_) {
      return null;
    }
  }
}

/// 恢复链的下一步。
enum RecoveryStep {
  /// 先试会话恢复：塞回快照 cookie 再刷新。
  restoreSession,

  /// 再试凭据静默登录：回填已存账号密码并自动提交。
  credentialLogin,

  /// 停手：没有可试的了（或被手动退出/凭据拦截挡住），露登录页让用户自己来。
  stop,
}

/// 自动重新登录的状态机（纯逻辑，可单测）——2.3.0 需求 1 的裁决核心：
///
/// 只要用户勾过「记住此设备」或「记住账号密码」，掉登录后按固定顺序恢复：
/// 先会话恢复（最多 [maxSessionAttempts] 次），再凭据静默登录（最多
/// [maxCredentialAttempts] 次）。次数卡死是防冻结红线：服务端同一账号当天
/// 输错 5 次就冻结，自动提交绝不能反复拿（可能已改掉的）旧密码去撞。
///
/// 两道闸：
/// - 手动退出（manualLogout）：唯一人工终止。置位后一切恢复停手，直到下一次
///   登录成功才解除。
/// - 凭据拦截（credentialBlocked）：一次凭据静默登录失败后置位（落盘持久），
///   之后只回填、不自动提交，直到下一次登录成功才解除。
class AutoLoginController {
  static const int maxSessionAttempts = 2;
  static const int maxCredentialAttempts = 1;

  bool _suppressedByManualLogout = false;
  bool credentialBlocked = false;

  int _sessionAttempts = 0;
  int _credentialAttempts = 0;

  bool get suppressedByManualLogout => _suppressedByManualLogout;
  int get sessionAttempts => _sessionAttempts;
  int get credentialAttempts => _credentialAttempts;

  /// 新一轮掉登录：只清本轮计数，两道闸不跟着清。
  bool _cancelled = false;
  bool get cancelled => _cancelled;
  int _generation = 0;
  int get generation => _generation;
  void cancelPending() {
    _cancelled = true;
    _generation++;
  }

  /// Reserve the only credential attempt before crossing the bridge. If the
  /// page changes, filling fails or an acknowledgement is lost, never replay.
  Future<bool> tryCredentialLogin({
    required bool Function() current,
    required Future<bool> Function() fill,
    required Future<bool> Function() submit,
  }) async {
    final owner = generation;
    bool active() =>
        current() &&
        owner == generation &&
        !_cancelled &&
        !_suppressedByManualLogout &&
        !credentialBlocked;
    if (!active() || _credentialAttempts >= maxCredentialAttempts) return false;
    recordAttempt(RecoveryStep.credentialLogin);
    try {
      if (!await fill() || !active()) return false;
      final clicked = await submit();
      return active() && clicked;
    } catch (_) {
      return false;
    }
  }

  void beginEpisode() {
    _generation++;
    _cancelled = false;
    _sessionAttempts = 0;
    _credentialAttempts = 0;
  }

  /// 登录成功：计数与两道闸全清零。
  void onLoginSuccess() {
    beginEpisode();
    _suppressedByManualLogout = false;
    credentialBlocked = false;
  }

  /// 手动退出账号：置闸并清计数，此后 next 一律 stop。
  void onManualLogout() {
    _suppressedByManualLogout = true;
    beginEpisode();
  }

  /// 裁决下一步（不改状态；真正执行前由调用方记一笔 recordAttempt）。
  RecoveryStep next({
    required bool hasFreshSession,
    required bool hasCredentials,
  }) {
    if (_cancelled || _suppressedByManualLogout) return RecoveryStep.stop;
    if (hasFreshSession && _sessionAttempts < maxSessionAttempts) {
      return RecoveryStep.restoreSession;
    }
    if (hasCredentials &&
        !credentialBlocked &&
        _credentialAttempts < maxCredentialAttempts) {
      return RecoveryStep.credentialLogin;
    }
    return RecoveryStep.stop;
  }

  /// 记一笔已执行的恢复动作。
  void recordAttempt(RecoveryStep step) {
    if (step == RecoveryStep.restoreSession) _sessionAttempts++;
    if (step == RecoveryStep.credentialLogin) _credentialAttempts++;
  }

  /// 本轮是否还可能恢复（给界面判断要不要继续盖住登录页）。
  bool canStillRecover({
    required bool hasFreshSession,
    required bool hasCredentials,
  }) =>
      next(hasFreshSession: hasFreshSession, hasCredentials: hasCredentials) !=
      RecoveryStep.stop;
}
