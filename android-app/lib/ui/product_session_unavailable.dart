import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData, MissingPluginException, PlatformException;

import '../services/qf_bridge.dart';
import 'theme.dart';

/// Native, local-only state. Never mount the legacy shell underneath this
/// page: a same-document navigation may start its iframe before Dart hears it.
class ProductSessionUnavailable extends StatefulWidget {
  const ProductSessionUnavailable({super.key, required this.product});

  final bool product;

  @override
  State<ProductSessionUnavailable> createState() =>
      _ProductSessionUnavailableState();
}

class _ProductSessionUnavailableState extends State<ProductSessionUnavailable> {
  static const _officialHelpAddress = "https://qfremote.top/help/#contact";
  static const _officialFeedbackChecklistAddress =
      'https://qfremote.top/help/#feedback-privacy-checklist';
  static const _officialAccountRecoveryAddress =
      "https://qfremote.top/help/#account-recovery";
  static const _officialLoginServiceAddress =
      'https://qfremote.top/help/#login-service-unavailable';
  static const _officialApiPreviewAddress =
      'https://qfremote.top/help/#api-manual-preview';
  static const _officialPermissionGuideAddress =
      'https://qfremote.top/help/#stop-or-revoke';
  static const _officialClosureAddress =
      'https://qfremote.top/help/#account-closure';
  static const _officialEntitlementHelpAddress =
      "https://qfremote.top/help/#expiry-next-steps";
  static const _officialEntitlementOrderAddress =
      'https://qfremote.top/help/#entitlement-unconfirmed';
  static const _officialAndroidReleaseAddress =
      'https://qfremote.top/download/#android';
  static const _officialAndroidUpdateAddress =
      'https://qfremote.top/download/#upgrade-android';
  static const _officialAndroidDownloadRecoveryAddress =
      'https://qfremote.top/download/#android-download-recovery';
  static const _officialAndroidRemovalAddress =
      'https://qfremote.top/download/#before-uninstall-android';

  static const _helpReceiptTimeout = Duration(seconds: 5);
  static const _retryInstalledVersionLabel = '重新读取本机安装版本';

  bool _openingHelp = false;
  Timer? _openWaitTimer;
  bool _openTimedOut = false;
  bool _helpFailed = false;
  bool _manualHelpVisible = false;
  int _manualHelpRevision = 0;
  bool _showReleaseGuide = false;
  final _installedVersionFocus = FocusNode();
  final _manualHelpFocus = FocusNode();
  final _feedbackVersionFocus = FocusNode();
  final _releaseGuideFocus = FocusNode();
  bool _readingInstalledVersion = false;
  bool _canRetryInstalledVersion = false;
  bool _hasInstalledVersion = false;
  String? _installedVersionText;
  Object? _copyAttempt;
  Timer? _copyWaitTimer;
  String? _copyHelpStatus;
  String? _copyReceiptAddress;

  void _toggleManualHelp() {
    setState(() {
      _manualHelpRevision++;
      _manualHelpVisible = !_manualHelpVisible;
      if (!_manualHelpVisible &&
          (_copyReceiptAddress == _officialHelpAddress ||
              _copyReceiptAddress == _officialFeedbackChecklistAddress)) {
        _copyReceiptAddress = null;
        _copyHelpStatus = null;
      }
    });
  }

  void _closeManualHelp() {
    if (!_manualHelpVisible) return;
    _toggleManualHelp();
    _manualHelpFocus.requestFocus();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _manualHelpVisible || !_manualHelpFocus.hasFocus) return;
      final target = _manualHelpFocus.context;
      if (target != null) unawaited(Scrollable.ensureVisible(target, alignment: 0.15));
    });
  }

  Future<void> _copyHelpAddress() async {
    if (!_manualHelpVisible || _copyAttempt != null) return;
    await _copyPublicAddress(_officialHelpAddress);
  }

  Future<void> _copyPublicAddress(String address) => _copyLocalText(address);

  Future<void> _copyLocalInstalledVersion(String version) async {
    if (!widget.product || !_hasInstalledVersion || version != _installedVersionText) return;
    await _copyLocalText(version, isVersion: true);
  }

  Future<void> _copyLocalText(String address, {bool isVersion = false}) async {
    if (_copyAttempt != null) return;
    final subject = isVersion ? '版本' : '地址';
    final attempt = Object();
    setState(() {
      _copyAttempt = attempt;
      _copyReceiptAddress = address;
      _copyHelpStatus = '正在等待系统确认复制，可手动选择上方$subject。';
    });
    // A short UI deadline is not cancellation of the write sent to Android.
    // Keep all explicit copy buttons gated until that write actually settles.
    final timer = Timer(_helpReceiptTimeout, () {
      if (!mounted || _copyAttempt != attempt || _copyReceiptAddress != address) return;
      setState(() {
        _copyHelpStatus = '未收到复制确认，可手动选择上方$subject。不会自动重试。';
      });
    });
    _copyWaitTimer = timer;
    var status = isVersion ? '无法复制，可手动选择上方版本。' : '无法复制，可手动输入上方地址。';
    try {
      await Clipboard.setData(ClipboardData(text: address));
      status = isVersion ? '已复制本机版本。' :
          address == _officialHelpAddress ? '已复制帮助地址。' : '已复制官方地址。';
    } on PlatformException {
      // Leave the manual path visible.
    } on MissingPluginException {
      // Leave the manual path visible.
    } finally {
      timer.cancel();
      _copyWaitTimer = null;
      if (mounted && _copyAttempt == attempt) {
        setState(() {
          _copyAttempt = null;
          // A late receipt is useful only if this address or version still owns the status.
          if (_copyReceiptAddress == address) _copyHelpStatus = status;
        });
      }
    }
  }

  @override
  void dispose() {
    _installedVersionFocus.dispose();
    _manualHelpFocus.dispose();
    _feedbackVersionFocus.dispose();
    _releaseGuideFocus.dispose();
    _copyWaitTimer?.cancel();
    _openWaitTimer?.cancel();
    super.dispose();
  }

  Future<void> _openHelp() async {
    if (_openingHelp) return;
    final disclosureRevision = _manualHelpRevision;
    setState(() {
      _openingHelp = true;
      _openTimedOut = false;
      _helpFailed = false;
    });
    var opened = false;
    var timedOut = false;
    // The browser handoff may still run after our display deadline.
    // Reveal the manual route without enabling a second system open request.
    final timer = Timer(_helpReceiptTimeout, () {
      if (!mounted || !_openingHelp) return;
      timedOut = true;
      setState(() {
        _helpFailed = true;
        _openTimedOut = true;
        if (_manualHelpRevision == disclosureRevision) _manualHelpVisible = true;
      });
    });
    _openWaitTimer = timer;
    try {
      opened = await QfBridge.channel
          .invokeMethod<bool>('support.openFeedback') ?? false;
    } on PlatformException {
      opened = false;
    } on MissingPluginException {
      opened = false;
    } finally {
      timer.cancel();
      _openWaitTimer = null;
      if (mounted) {
        setState(() {
          _openingHelp = false;
          if (!timedOut) {
            _helpFailed = !opened;
            if (!opened && _manualHelpRevision == disclosureRevision) _manualHelpVisible = true;
          }
        });
      }
    }
  }

  void _focusInstalledVersion() {
    final target = _installedVersionFocus.context;
    if (target == null) return;
    unawaited(Scrollable.ensureVisible(target, alignment: 0.15));
    _installedVersionFocus.requestFocus();
  }

  void _focusVersionGuide(FocusNode node) {
    final target = node.context;
    if (target == null) return;
    unawaited(Scrollable.ensureVisible(target, alignment: 0.15));
    node.requestFocus();
  }

  Future<void> _readInstalledVersion() async {
    if (!widget.product || _readingInstalledVersion) return;
    setState(() {
      _readingInstalledVersion = true;
      if (_copyReceiptAddress == _installedVersionText) {
        _copyReceiptAddress = null;
        _copyHelpStatus = null;
      }
      _hasInstalledVersion = false;
      _installedVersionText = '正在读取本机安装版本…';
    });
    const fallback = '未读取';
    var name = fallback;
    var code = fallback;
    var timedOut = false;
    var bridgeMissing = false;
    try {
      final reply = await QfBridge.channel
          .invokeMethod<Object?>('app.readInstalledVersion')
          .timeout(_helpReceiptTimeout);
      final info = reply is Map<Object?, Object?> ? reply : null;
      final candidate = info?['versionName'];
      final build = info?['versionCode'];
      if (candidate is String &&
          RegExp(r'^[0-9]{1,5}(?:\.[0-9]{1,5}){1,3}(?:[-+][A-Za-z0-9.-]{1,32})?$')
              .hasMatch(candidate) &&
          candidate == candidate.trim()) {
        name = candidate;
      }
      if (build is int && build > 0) code = build.toString();
    } on TimeoutException {
      timedOut = true; // No verified result from the local package manager.
    } on PlatformException {
      // Do not substitute the official release version.
    } on MissingPluginException {
      bridgeMissing = true; // Older shells may not implement this optional lookup.
    }
    if (!mounted) return;
    setState(() {
      _readingInstalledVersion = false;
      _hasInstalledVersion = name != fallback || code != fallback;
      _canRetryInstalledVersion = !bridgeMissing && !_hasInstalledVersion;
      _installedVersionText = timedOut
          ? '本机安装版本未读取：读取超时，可点“$_retryInstalledVersionLabel”。'
          : '本机安装版本：$name；构建号：$code。';
    });
  }

  @override
  Widget build(BuildContext context) {
    // Deliberately no home/routes/Navigator. Initial routes and later
    // navigation messages must not open a previous device or a login shell.
    return MaterialApp(
      title: 'QFRemote',
      debugShowCheckedModeBanner: false,
      theme: QfTheme.light(),
      darkTheme: QfTheme.dark(),
      // Text selection needs a local overlay, not a route or Navigator.
      builder: (context, _) => Overlay.wrap(child: _body(context)),
    );
  }

  Widget _body(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 400),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Semantics(
                    header: true,
                    child: Text(
                      widget.product ? '远程连接尚未开放' : '连接配置不可用',
                      style: theme.textTheme.headlineSmall,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    widget.product
                        ? '此构建尚未接入 QFCore 会话服务，未连接任何设备；AI 桥接尚未开放。'
                        : '此构建缺少有效的会话配置，未连接任何设备。',
                    style: theme.textTheme.bodyLarge,
                  ),
                  const SizedBox(height: 12),
                  if (widget.product)
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(48, 48),
                          visualDensity: VisualDensity.standard,
                        ),
                        onPressed: _showOfficialReleaseGuide,
                        child: const Text(
                          '跳到 Android 官网发布说明',
                          textAlign: TextAlign.center,
                        ),
                      ),
                    ),
                  Semantics(
                    header: true,
                    child: Text(
                      '帮助与反馈',
                      style: theme.textTheme.titleMedium,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '官网反馈表单暂未开放，可先查看官方求助与反馈说明。只打开说明，不会提交问题或发送日志。公开论坛不能代替私密反馈；不要发账号、订单凭证或完整密钥。先在本机只记版本、时间和复现步骤。截图非必需；确有需要时，先遮住账号、设备编号和远程画面。另存处理后的副本，重新打开确认只剩相关提示；不要发送原图。无法确认截图已脱敏时，改用文字描述，不附图。',
                    style: theme.textTheme.bodyMedium,
                  ),
                  if (widget.product) ...[
                    const SizedBox(height: 4),
                    Text(
                      '需要记录版本时，点“跳到本机版本按钮”后，再点“查看本机安装版本”。只复制版本和构建号；查不到就记“未读取”，不要用官网发布版本替代。',
                      style: theme.textTheme.bodyMedium,
                    ),
                    TextButton(
                      style: TextButton.styleFrom(
                        minimumSize: const Size(48, 48),
                        visualDensity: VisualDensity.standard,
                      ),
                      focusNode: _feedbackVersionFocus,
                      onPressed: _focusInstalledVersion,
                      child: const Text('跳到本机版本按钮'),
                    ),
                  ],
                  TextButton(
                    style: TextButton.styleFrom(
                      minimumSize: const Size(48, 48),
                      visualDensity: VisualDensity.standard,
                    ),
                    onPressed: _openingHelp ? null : _openHelp,
                    child: const Text('查看官方反馈说明'),
                  ),
                  if (_openingHelp || _helpFailed)
                    Semantics(
                      liveRegion: true,
                      child: Text(
                        _openTimedOut
                            ? (_openingHelp
                                ? '未收到浏览器打开确认。可使用手动帮助地址；不会自动重复打开。'
                                : '未收到浏览器打开确认。可使用手动帮助地址，或确认未打开后重试。')
                            : (_openingHelp
                                ? '正在打开浏览器…'
                                : '无法打开浏览器。可手动打开 qfremote.top 帮助中心：展开手动帮助地址，或再试一次。'),
                        style: theme.textTheme.bodyMedium,
                      ),
                    ),
                  // A system launch receipt cannot confirm that the page loaded.
                  TextButton(
                    style: TextButton.styleFrom(
                      minimumSize: const Size(48, 48),
                      visualDensity: VisualDensity.standard,
                    ),
                    focusNode: _manualHelpFocus,
                    onPressed: _toggleManualHelp,
                    child: Text(_manualHelpVisible ? '收起帮助地址' : '手动查看帮助地址'),
                  ),
                  if (_manualHelpVisible) ...[
                    const SizedBox(height: 8),
                    SelectableText(
                      _officialHelpAddress,
                      style: theme.textTheme.bodySmall,
                    ),
                    TextButton(
                      style: TextButton.styleFrom(
                        minimumSize: const Size(48, 48),
                        visualDensity: VisualDensity.standard,
                      ),
                      onPressed: _copyAttempt == null ? _copyHelpAddress : null,
                      child: const Text('复制帮助地址'),
                    ),
                    ..._publicCopyReceipt(_officialHelpAddress),
                    if (widget.product) ...[
                      const SizedBox(height: 12),
                      const Text('官网反馈脱敏清单地址'),
                      const SelectableText(_officialFeedbackChecklistAddress),
                      _publicCopyAction(_officialFeedbackChecklistAddress, '复制反馈脱敏清单地址'),
                      ..._publicCopyReceipt(_officialFeedbackChecklistAddress),
                    ],
                    TextButton(
                      style: TextButton.styleFrom(
                        minimumSize: const Size(48, 48),
                        visualDensity: VisualDensity.standard,
                      ),
                      onPressed: _closeManualHelp,
                      child: const Text('收起此处帮助地址'),
                    ),
                  ],
                  if (widget.product) ...[
                    const SizedBox(height: 12),
                    ExpansionTile(
                      tilePadding: EdgeInsets.zero,
                      title: const Text('账号恢复说明'),
                      onExpansionChanged: (expanded) =>
                          _onHelpTopicExpanded(expanded, _officialAccountRecoveryAddress),
                      childrenPadding: const EdgeInsets.only(bottom: 12),
                      expandedCrossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('可长按复制地址，在浏览器查看。这里不会重置密码或提交申诉。'),
                        const SelectableText(_officialAccountRecoveryAddress),
                        _publicCopyAction(_officialAccountRecoveryAddress, '复制账号恢复说明地址'),
                        ..._publicCopyReceipt(_officialAccountRecoveryAddress),
                      ],
                    ),
                    ExpansionTile(
                      tilePadding: EdgeInsets.zero,
                      title: const Text('登录服务不可用'),
                      onExpansionChanged: (expanded) =>
                          _onHelpTopicExpanded(expanded, _officialLoginServiceAddress),
                      childrenPadding: const EdgeInsets.only(bottom: 12),
                      expandedCrossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('服务不可用不等于密码错误，不必重新注册。可选取下方官网排查地址。'),
                        const SelectableText(_officialLoginServiceAddress),
                        _publicCopyAction(_officialLoginServiceAddress, '复制登录服务排查地址'),
                        ..._publicCopyReceipt(_officialLoginServiceAddress),
                      ],
                    ),
                    ExpansionTile(
                      tilePadding: EdgeInsets.zero,
                      title: const Text('API 预览说明'),
                      onExpansionChanged: (expanded) =>
                          _onHelpTopicExpanded(expanded, _officialApiPreviewAddress),
                      childrenPadding: const EdgeInsets.only(bottom: 12),
                      expandedCrossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('正式 API 桥接尚未开放。复制下方地址后，可在浏览器手动打开官网说明。复制地址不会发起下载，不生成密钥或连接设备。'),
                        const SelectableText(_officialApiPreviewAddress),
                        _publicCopyAction(_officialApiPreviewAddress, '复制 API 预览说明地址'),
                        ..._publicCopyReceipt(_officialApiPreviewAddress),
                      ],
                    ),
                    ExpansionTile(
                      tilePadding: EdgeInsets.zero,
                      title: const Text('停止查看与撤销授权'),
                      onExpansionChanged: (expanded) =>
                          _onHelpTopicExpanded(expanded, _officialPermissionGuideAddress),
                      childrenPadding: const EdgeInsets.only(bottom: 12),
                      expandedCrossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('这里只提供官网说明，不会修改设备权限或让设备下线。'),
                        const SelectableText(_officialPermissionGuideAddress),
                        _publicCopyAction(_officialPermissionGuideAddress, '复制停止查看与撤销授权说明地址'),
                        ..._publicCopyReceipt(_officialPermissionGuideAddress),
                      ],
                    ),
                    ExpansionTile(
                      tilePadding: EdgeInsets.zero,
                      title: const Text('账户注销说明'),
                      onExpansionChanged: (expanded) =>
                          _onHelpTopicExpanded(expanded, _officialClosureAddress),
                      childrenPadding: const EdgeInsets.only(bottom: 12),
                      expandedCrossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('候选版不能发起或撤回注销。说明不是受理回执，不会启动冷静期；15 天只是计划。可复制下方官网地址。'),
                        const SelectableText(_officialClosureAddress),
                        _publicCopyAction(_officialClosureAddress, '复制账户注销说明地址'),
                        ..._publicCopyReceipt(_officialClosureAddress),
                      ],
                    ),
                    ExpansionTile(
                      tilePadding: EdgeInsets.zero,
                      title: const Text('权益与到期说明'),
                      onExpansionChanged: (expanded) =>
                          _onHelpTopicExpanded(expanded, _officialEntitlementHelpAddress),
                      expandedCrossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('连接尚未核对不代表会员已过期，是否到期以原账号显示的实际状态为准。可长按复制地址查看；此处不会购买或续费。'),
                        const Text('Pro 到期后，普通会员仍在有效期内才可继续使用普通权益。超额设备暂停访问，不删除设备记录。权益恢复后也要重新核对设备。'),
                        const SelectableText(_officialEntitlementHelpAddress),
                        _publicCopyAction(_officialEntitlementHelpAddress, '复制权益说明地址'),
                        ..._publicCopyReceipt(_officialEntitlementHelpAddress),
                      ],
                    ),
                    ExpansionTile(
                      tilePadding: EdgeInsets.zero,
                      title: const Text('已付款或权益未核对'),
                      onExpansionChanged: (expanded) =>
                          _onHelpTopicExpanded(expanded, _officialEntitlementOrderAddress),
                      expandedCrossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('先核对原账号和原订单，不要重复付款。这里只提供官方说明地址。'),
                        const SelectableText(_officialEntitlementOrderAddress),
                        _publicCopyAction(_officialEntitlementOrderAddress, '复制原订单核对说明地址'),
                        ..._publicCopyReceipt(_officialEntitlementOrderAddress),
                      ],
                    ),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(48, 48),
                          visualDensity: VisualDensity.standard,
                        ),
                        focusNode: _installedVersionFocus,
                        onPressed: _readingInstalledVersion
                            ? null
                            : _readInstalledVersion,
                        child: Text(
                          _canRetryInstalledVersion
                              ? _retryInstalledVersionLabel
                              : '查看本机安装版本',
                          textAlign: TextAlign.center,
                        ),
                      ),
                    ),
                    if (_installedVersionText case final version?)
                      if (_hasInstalledVersion) ...[
                        Semantics(liveRegion: true, child: SelectableText(version)),
                        Text(
                          '可长按复制此行，只含版本和构建号，不含账号或设备编号。',
                          style: theme.textTheme.bodySmall,
                        ),
                        _versionCopyAction(version),
                        ..._publicCopyReceipt(version),
                      ] else
                        Semantics(liveRegion: true, child: Text(version)),
                    if (!_readingInstalledVersion && _installedVersionText != null) ...[
                      TextButton(
                        style: TextButton.styleFrom(
                          minimumSize: const Size(48, 48),
                          visualDensity: VisualDensity.standard,
                        ),
                        onPressed: _dismissInstalledVersion,
                        child: const Text('收起本机安装版本'),
                      ),
                      Wrap(
                        spacing: 8,
                        children: [
                          TextButton(
                            style: TextButton.styleFrom(
                              minimumSize: const Size(48, 48),
                              visualDensity: VisualDensity.standard,
                            ),
                            onPressed: () => _focusVersionGuide(_feedbackVersionFocus),
                            child: const Text('返回反馈准备说明'),
                          ),
                          TextButton(
                            style: TextButton.styleFrom(
                              minimumSize: const Size(48, 48),
                              visualDensity: VisualDensity.standard,
                            ),
                            onPressed: () => _focusVersionGuide(_releaseGuideFocus),
                            child: const Text('返回 Android 版本与更新指引'),
                          ),
                        ],
                      ),
                    ],
                  ],
                  if (widget.product) const ProductDirectoryHelp(),
                  if (widget.product)
                    _manualReleaseGuide(theme),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  void _onHelpTopicExpanded(bool expanded, String address) {
    if (expanded || _copyReceiptAddress != address) return;
    // Hiding this topic invalidates its UI receipt, not the OS clipboard write.
    setState(() {
      _copyReceiptAddress = null;
      _copyHelpStatus = null;
    });
  }

  Widget _versionCopyAction(String version) {
    return TextButton(
      style: TextButton.styleFrom(
        minimumSize: const Size(48, 48),
        visualDensity: VisualDensity.standard,
      ),
      onPressed: _copyAttempt == null ? () => _copyLocalInstalledVersion(version) : null,
      child: const Text('复制本机版本'),
    );
  }

  void _dismissInstalledVersion() {
    if (_readingInstalledVersion || _installedVersionText == null) return;
    setState(() {
      if (_copyReceiptAddress == _installedVersionText) {
        _copyReceiptAddress = null;
        _copyHelpStatus = null;
      }
      _installedVersionText = null;
      _hasInstalledVersion = false;
      _canRetryInstalledVersion = false;
    });
    _installedVersionFocus.requestFocus();
  }

  Widget _publicCopyAction(String address, String label) {
    return TextButton(
      style: TextButton.styleFrom(
        minimumSize: const Size(48, 48),
        visualDensity: VisualDensity.standard,
      ),
      onPressed: _copyAttempt == null ? () => _copyPublicAddress(address) : null,
      child: Text(label),
    );
  }

  List<Widget> _publicCopyReceipt(String address) => [
    if (_copyReceiptAddress == address)
      if (_copyHelpStatus case final status?)
        Semantics(liveRegion: true, child: Text(status)),
  ];

  void _showOfficialReleaseGuide() {
    if (!_showReleaseGuide) _toggleReleaseGuide();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_showReleaseGuide) return;
      _focusVersionGuide(_releaseGuideFocus);
    });
  }

  void _toggleReleaseGuide() {
    setState(() {
      _showReleaseGuide = !_showReleaseGuide;
      if (!_showReleaseGuide &&
          (_copyReceiptAddress == _officialAndroidReleaseAddress ||
              _copyReceiptAddress == _officialAndroidRemovalAddress ||
              _copyReceiptAddress == _officialAndroidDownloadRecoveryAddress ||
              _copyReceiptAddress == _officialAndroidUpdateAddress)) {
        _copyReceiptAddress = null;
        _copyHelpStatus = null;
      }
    });
  }

  void _closeReleaseGuide() {
    if (!_showReleaseGuide) return;
    _toggleReleaseGuide();
    _releaseGuideFocus.requestFocus();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _showReleaseGuide || !_releaseGuideFocus.hasFocus) return;
      final target = _releaseGuideFocus.context;
      if (target != null) unawaited(Scrollable.ensureVisible(target, alignment: 0.15));
    });
  }

  Widget _manualReleaseGuide(ThemeData theme) {
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: double.infinity,
            child: OutlinedButton(
              focusNode: _releaseGuideFocus,
              style: OutlinedButton.styleFrom(
                minimumSize: const Size(48, 48),
                visualDensity: VisualDensity.standard,
              ),
              onPressed: _toggleReleaseGuide,
              child: Text(
                _showReleaseGuide
                    ? '收起 Android 版本、更新与卸载指引地址'
                    : '手动查看 Android 版本、更新与卸载指引地址',
                textAlign: TextAlign.center,
              ),
            ),
          ),
          if (_showReleaseGuide) ...[
            const SizedBox(height: 8),
            Text(
              '长按复制下方地址，在浏览器查看官网发布说明。官网发布记录不代表本机版本，不会自动下载或更新。',
              style: theme.textTheme.bodyMedium,
            ),
            const SizedBox(height: 4),
            SelectableText(
              _officialAndroidReleaseAddress,
              style: theme.textTheme.bodySmall,
            ),
            _publicCopyAction(_officialAndroidReleaseAddress, '复制 Android 官网版本地址'),
            ..._publicCopyReceipt(_officialAndroidReleaseAddress),
            const SizedBox(height: 12),
            const Text('Android 更新失败排查'),
            const Text('更新失败先保留本机数据，记录实际安装版本，查不到就记“未读取”。此地址只提供官网说明，不会安装或下载。'),
            TextButton(
              style: TextButton.styleFrom(
                minimumSize: const Size(48, 48),
                visualDensity: VisualDensity.standard,
              ),
              onPressed: _focusInstalledVersion,
              child: const Text('跳到本机版本按钮'),
            ),
            SelectableText(
              _officialAndroidUpdateAddress,
              style: theme.textTheme.bodySmall,
            ),
            _publicCopyAction(_officialAndroidUpdateAddress, '复制 Android 更新排查地址'),
            ..._publicCopyReceipt(_officialAndroidUpdateAddress),
            const SizedBox(height: 12),
            const Text('Android 下载中断或校验不符'),
            const Text('下载未完成或校验不符时不要安装。此地址只提供官网恢复指引。'),
            SelectableText(
              _officialAndroidDownloadRecoveryAddress,
              style: theme.textTheme.bodySmall,
            ),
            _publicCopyAction(_officialAndroidDownloadRecoveryAddress, '复制 Android 下载恢复地址'),
            ..._publicCopyReceipt(_officialAndroidDownloadRecoveryAddress),
            const SizedBox(height: 12),
            const Text('Android 卸载或重装前先核对'),
            const Text('覆盖安装失败先保留本机数据。此地址只提供指引，不会卸载或清除数据。'),
            SelectableText(
              _officialAndroidRemovalAddress,
              style: theme.textTheme.bodySmall,
            ),
            _publicCopyAction(_officialAndroidRemovalAddress, '复制 Android 卸载前指引地址'),
            ..._publicCopyReceipt(_officialAndroidRemovalAddress),
            TextButton(
              style: TextButton.styleFrom(
                minimumSize: const Size(48, 48),
                visualDensity: VisualDensity.standard,
              ),
              onPressed: _closeReleaseGuide,
              child: const Text('收起此处 Android 指引地址'),
            ),
          ],
        ],
      ),
    );
  }
}


/// Public, local-only instructions for a directory that could not be checked.
/// The address is selectable even when the device is offline.
final class ProductDirectoryHelp extends StatelessWidget {
  const ProductDirectoryHelp({super.key});

  static const _address = 'https://qfremote.top/help/#directory-recovery';
  static const _networkGuide = 'https://qfremote.top/help/#network-recovery';

  @override
  Widget build(BuildContext context) {
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      childrenPadding: const EdgeInsets.only(bottom: 12),
      expandedCrossAxisAlignment: CrossAxisAlignment.start,
      title: const Text('设备目录排查'),
      children: [
        const Text(
          '网络恢复不代表设备已核对。可长按复制官网地址，再在浏览器中打开说明。此操作不会重新连接或提交反馈。',
        ),
        const SizedBox(height: 4),
        SelectableText(
          _address,
          style: Theme.of(context).textTheme.bodySmall,
        ),
        const SizedBox(height: 8),
        const Text('断网恢复排查：区分登录、设备目录与旧会话。可手动复制下方说明地址。'),
        SelectableText(
          _networkGuide,
          style: Theme.of(context).textTheme.bodySmall,
        ),
      ],
    );
  }
}
