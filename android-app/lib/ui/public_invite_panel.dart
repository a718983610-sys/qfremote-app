import 'dart:async';

import 'package:flutter/material.dart';

import '../services/public_invite_activity.dart';
import 'theme.dart';

/// “我的”可见时才挂载。打开说明再次读公开状态，不打开会移植会话的网页壳。
class PublicInvitePanel extends StatefulWidget {
  const PublicInvitePanel({
    super.key,
    required this.palette,
    required this.now,
    required this.version,
  });

  final QfPalette palette;
  final DateTime Function() now;
  final String version;

  @override
  State<PublicInvitePanel> createState() => _PublicInvitePanelState();
}

class _PublicInvitePanelState extends State<PublicInvitePanel>
    with WidgetsBindingObserver {
  final _reader = PublicInviteReader();
  Timer? _expires;
  int _generation = 0;
  bool _foreground = true;
  bool _current = false;
  bool _loading = false;
  bool _checkingDetails = false;
  bool _details = false;
  String? _notice;
  PublicInviteActivity? _status;

  bool get _visible => _foreground && _current;
  bool get _ended => PublicInviteActivity.endedAt(widget.now());

  @override
  void initState() {
    super.initState();
    final state = WidgetsBinding.instance.lifecycleState;
    _foreground = state == null || state == AppLifecycleState.resumed;
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final current = ModalRoute.isCurrentOf(context) ?? true;
    if (current == _current) return;
    _current = current;
    _reset();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (foreground == _foreground) return;
    _foreground = foreground;
    setState(_reset);
  }

  void _clear() {
    ++_generation;
    _expires?.cancel();
    _reader.cancel();
    _details = false;
    _checkingDetails = false;
    _notice = null;
    _loading = false;
    _status = _ended ? PublicInviteActivity.ended : null;
  }

  void _reset() {
    _clear();
    if (!_visible || _ended) return;
    final ticket = _generation;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _visible && ticket == _generation) unawaited(_read());
    });
  }

  // 取消、失效后只保留硬截止计时，不自动重查，也不回退到旧的开放结果。
  void _awaitRefresh(String notice) {
    _clear();
    if (_ended || !_visible) return;
    _notice = notice;
    final ticket = _generation;
    _expires = Timer(
      PublicInviteActivity.endExclusive.difference(widget.now()),
      () {
        if (mounted && ticket == _generation) setState(_clear);
      },
    );
  }

  void _expireAfter(int ticket, Duration maxAge) {
    _expires?.cancel();
    final left = PublicInviteActivity.endExclusive.difference(widget.now());
    _expires = Timer(left < maxAge ? left : maxAge, () {
      if (!mounted || ticket != _generation) return;
      setState(
        () => _awaitRefresh(_loading ? '核对超时，请刷新活动状态。' : '上次核对结果已失效，请刷新活动状态。'),
      );
    });
  }

  Future<void> _read({bool explain = false}) async {
    if (!_visible || _loading) return;
    if (explain && _status != PublicInviteActivity.open) return;
    setState(() {
      _clear();
      _loading = !_ended;
      _checkingDetails = explain;
    });
    if (!_loading) return;
    final ticket = _generation;
    _expireAfter(ticket, const Duration(seconds: 16));
    final result = await _reader.fetch(
      now: widget.now,
      version: widget.version,
    );
    if (!mounted || !_visible || ticket != _generation) return;
    _expires?.cancel();
    setState(() {
      _loading = false;
      _status = _ended ? PublicInviteActivity.ended : result;
      _details = explain && _status == PublicInviteActivity.open;
    });
    if (_status != PublicInviteActivity.ended) {
      // 只失效，不轮询。重新点击或回到当前页时重新确认。
      _expireAfter(ticket, const Duration(minutes: 1));
    }
  }

  @override
  void dispose() {
    ++_generation;
    _expires?.cancel();
    _reader.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.palette;
    final status = _ended ? PublicInviteActivity.ended : _status;
    final loading = _loading && !_ended;
    final text = loading
        ? '正在核对活动状态…'
        : switch (status) {
            null => _notice ?? '活动状态尚未确认。',
            PublicInviteActivity.unavailable => '暂时无法确认活动状态，请稍后重试。',
            PublicInviteActivity.notLaunched => '活动尚未开放。',
            PublicInviteActivity.ended => '活动已结束',
            PublicInviteActivity.open => '活动已开放，截止至北京时间 2030 年 1 月 1 日（含当天）。',
          };
    final ticket = _generation;
    // 读屏与键盘共享同一按钮；重查时保留发起操作的焦点，不跳至下面的账号项。
    Widget action(String label, VoidCallback onTap, {bool? expanded}) =>
        MergeSemantics(
          key: ValueKey(loading ? _checkingDetails : expanded != null),
          child: Semantics(
            expanded: expanded,
            child: TextButton(
              style: TextButton.styleFrom(
                foregroundColor: p.brand,
                minimumSize: const Size(48, 48),
                padding: const EdgeInsets.symmetric(horizontal: 8),
              ),
              onPressed: onTap,
              child: Text(label, textAlign: TextAlign.center),
            ),
          ),
        );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Semantics(
          header: true,
          child: Text('普通邀新与星耀创始者', style: QfType.title16(p.onCard)),
        ),
        const SizedBox(height: 6),
        Semantics(
          liveRegion: true,
          child: Text(text, style: QfType.body14(p.onCardDim)),
        ),
        if (status != PublicInviteActivity.ended)
          Wrap(
            spacing: 8,
            children: [
              if (loading)
                action('取消核对', () {
                  if (!_loading || ticket != _generation) return;
                  setState(() => _awaitRefresh('已取消核对，请刷新活动状态。'));
                })
              else ...[
                if (status == PublicInviteActivity.open)
                  action(
                    _details ? '收起活动说明' : '查看活动说明',
                    _details
                        ? () => setState(() => _details = false)
                        : () => _read(explain: true),
                    expanded: _details,
                  ),
                action('刷新活动状态', () => _read()),
              ],
            ],
          ),
        if (status == PublicInviteActivity.open && _details)
          Semantics(
            liveRegion: true,
            child: Text(
              '普通邀新与星耀创始者共用活动截止日期，不自动延期。这里仅展示公开说明，不提供个人邀请码、进度或奖励领取。',
              style: QfType.body14(p.onCard),
            ),
          ),
      ],
    );
  }
}
