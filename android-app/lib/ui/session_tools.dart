import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app/design_tokens.dart';
import '../core/session_perf.dart';
import 'theme.dart';

/// 只覆盖工具本身。手势、鼠标和键盘事件仍由设备槽原有的 WebView 处理；
/// 不在画面上铺透明的手势识别器，也不模拟远端按键。
class QfSessionTools extends StatefulWidget {
  const QfSessionTools({
    super.key,
    required this.palette,
    required this.perf,
    required this.initialDock,
    required this.onDock,
    required this.fullscreen,
    required this.onFullscreen,
    required this.onSampling,
    required this.onLeave,
    this.onHideKeyboard,
  });

  final QfPalette palette;
  final SessionPerfTracker perf;
  final ({bool right, double fraction}) initialDock;
  final void Function(bool right, double fraction) onDock;
  final bool fullscreen;
  final VoidCallback onFullscreen;
  final VoidCallback onSampling;
  final VoidCallback onLeave;
  final VoidCallback? onHideKeyboard;

  @override
  State<QfSessionTools> createState() => QfSessionToolsState();
}

enum _Panel { closed, tools, leave }

class QfSessionToolsState extends State<QfSessionTools>
    with WidgetsBindingObserver {
  static const _target = kMinInteractiveDimension;
  _Panel _panel = _Panel.closed;
  late bool _right = widget.initialDock.right;
  late double _fraction = widget.initialDock.fraction;
  Offset? _drag;
  final _trigger = FocusNode(debugLabel: 'session tools');
  final _close = FocusNode(debugLabel: 'close session tools');

  // 收起到下一次重绘前，旧 InkWell 仍能收到抬手或第二次点击。
  // 先同步作废旧面板的回调，再用新的 key 丢弃尚未结束的手势识别器。
  int _inputEpoch = 0;
  bool _foreground = true;

  @override
  void initState() {
    super.initState();
    final binding = WidgetsBinding.instance;
    binding.addObserver(this);
    final state = binding.lifecycleState;
    _foreground = state == null || state == AppLifecycleState.resumed;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (!mounted || _foreground == foreground) return;
    _foreground = foreground;
    dismiss();
  }

  bool _current(int epoch) => mounted && _foreground && epoch == _inputEpoch;

  VoidCallback _guard(VoidCallback action) {
    final epoch = _inputEpoch;
    return () {
      if (_current(epoch)) action();
    };
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _trigger.dispose();
    _close.dispose();
    super.dispose();
  }

  void _show(_Panel next, {bool restore = true}) {
    final epoch = ++_inputEpoch;
    setState(() {
      _drag = null;
      _panel = next;
    });
    if (!restore || widget.onHideKeyboard != null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_current(epoch) || _panel != next) return;
      if (next == _Panel.closed) {
        _trigger.requestFocus();
      } else {
        _close.requestFocus();
      }
    });
  }

  void dismiss() {
    // 即使当前是收起的工具球，也可能已经按下而尚未触发 onPressed。
    _show(_Panel.closed, restore: false);
    if (_trigger.hasFocus) _trigger.unfocus();
    if (_close.hasFocus) _close.unfocus();
  }

  /// 系统返回只执行一个本地动作，永远不会直接结束已打开的会话。
  bool handleBack() {
    if (!_foreground) return true;
    if (_panel != _Panel.closed) {
      _show(_Panel.closed);
    } else if (widget.onHideKeyboard != null) {
      widget.onHideKeyboard!();
    } else if (widget.fullscreen) {
      widget.onFullscreen();
    } else {
      _show(_Panel.leave);
    }
    return true;
  }

  void _perform(VoidCallback action) {
    _show(_Panel.closed, restore: false);
    action();
  }

  @override
  Widget build(BuildContext context) {
    if (!_foreground) return const SizedBox.shrink();
    final gestures = MediaQuery.systemGestureInsetsOf(context);
    final safe = MediaQuery.paddingOf(context);
    // 外壳 SafeArea 已消耗部分系统边距。使用局部尺寸，IME 由 Scaffold
    // adjustResize 扣除一次，不能再减 viewInsets.bottom。
    return Stack(
      key: ValueKey(_inputEpoch),
      fit: StackFit.expand,
      children: [
        if (_panel != _Panel.closed)
          ModalBarrier(
            color: widget.palette.scrim,
            semanticsLabel: '收起会话工具',
            onDismiss: _guard(() => _show(_Panel.closed)),
          ),
        Padding(
          padding: EdgeInsets.fromLTRB(
            math.max(gestures.left, safe.left) + QfSpacing.sm,
            (widget.fullscreen ? safe.top : 0) + QfSpacing.sm,
            math.max(gestures.right, safe.right) + QfSpacing.sm,
            math.max(gestures.bottom, widget.fullscreen ? safe.bottom : 0) +
                QfSpacing.sm,
          ),
          child: LayoutBuilder(
            builder: (context, box) {
              final travel = Offset(
                math.max(0, box.maxWidth - _target),
                math.max(0, box.maxHeight - _target),
              );
              final wide = box.maxWidth > box.maxHeight;
              if (_panel != _Panel.closed) {
                return _drawer(context, wide);
              }
              return _ball(context, travel);
            },
          ),
        ),
      ],
    );
  }

  Widget _ball(BuildContext context, Offset travel) {
    final p = widget.palette;
    final anchor = Offset(_right ? 1 : 0, _fraction);
    final point = _drag ?? anchor;
    final epoch = _inputEpoch;
    void finish() {
      final value = _drag;
      if (!_current(epoch) || value == null) return;
      setState(() {
        _right = value.dx >= .5;
        _fraction = value.dy;
        _drag = null;
      });
      widget.onDock(_right, _fraction);
    }

    return AnimatedAlign(
      alignment: Alignment(point.dx * 2 - 1, point.dy * 2 - 1),
      duration: _drag == null
          ? QfMotion.resolve(context, QfDuration.fast)
          : Duration.zero,
      curve: Curves.easeOutCubic,
      child: GestureDetector(
        excludeFromSemantics: true,
        onPanStart: (_) {
          if (_current(epoch)) setState(() => _drag = anchor);
        },
        onPanUpdate: (event) {
          final old = _drag;
          if (!_current(epoch) || old == null) return;
          setState(() {
            _drag = Offset(
              travel.dx == 0
                  ? old.dx
                  : (old.dx + event.delta.dx / travel.dx).clamp(0.0, 1.0),
              travel.dy == 0
                  ? old.dy
                  : (old.dy + event.delta.dy / travel.dy).clamp(0.0, 1.0),
            );
          });
        },
        onPanCancel: _guard(() => setState(() => _drag = null)),
        onPanEnd: (_) => finish(),
        child: Material(
          color: p.surface0,
          elevation: p.isDark ? 0 : 3,
          shadowColor: p.scrim,
          shape: CircleBorder(side: BorderSide(color: p.lineStrong)),
          child: SizedBox.square(
            dimension: _target,
            child: Semantics(
              hint: '拖动可停靠在左侧或右侧',
              child: IconButton(
                tooltip: '会话工具',
                focusNode: _trigger,
                onPressed: _guard(() => _show(_Panel.tools)),
                icon: Icon(Icons.tune_rounded, color: p.textPrimary),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _drawer(BuildContext context, bool wide) {
    final p = widget.palette;
    final leaving = _panel == _Panel.leave;
    final title = leaving ? '退出当前会话？' : '会话工具';
    final close = _guard(() => _show(_Panel.closed));
    return CallbackShortcuts(
      bindings: {const SingleActivator(LogicalKeyboardKey.escape): close},
      child: FocusScope(
        child: Align(
          alignment: wide
              ? (_right ? Alignment.centerRight : Alignment.centerLeft)
              : Alignment.bottomCenter,
          child: ConstrainedBox(
            constraints: BoxConstraints(maxWidth: wide ? 320 : 420),
            child: Material(
              color: p.surface0,
              clipBehavior: Clip.antiAlias,
              shape: RoundedRectangleBorder(
                side: BorderSide(color: p.lineStrong),
                borderRadius: BorderRadius.circular(QfRadius.xl),
              ),
              child: SingleChildScrollView(
                key: ValueKey(_panel),
                primary: false,
                padding: const EdgeInsets.all(QfSpacing.md),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        const SizedBox(width: QfSpacing.sm),
                        Expanded(
                          child: Semantics(
                            header: true,
                            child: Text(
                              title,
                              style: QfType.title16(p.textPrimary),
                            ),
                          ),
                        ),
                        SizedBox.square(
                          dimension: _target,
                          child: IconButton(
                            tooltip: leaving ? '取消退出' : '关闭会话工具',
                            focusNode: _close,
                            onPressed: close,
                            icon: Icon(
                              Icons.close_rounded,
                              color: p.textPrimary,
                            ),
                          ),
                        ),
                      ],
                    ),
                    if (leaving) ...[
                      Padding(
                        padding: const EdgeInsets.all(QfSpacing.sm),
                        child: Text(
                          '退出后返回设备列表。',
                          style: QfType.body14(p.textSecondary),
                        ),
                      ),
                      // 安全选择保持中性色，和下方破坏性动作拉开间距。
                      Ink(
                        decoration: BoxDecoration(
                          color: p.surface1,
                          borderRadius: BorderRadius.circular(QfRadius.md),
                          border: Border.all(color: p.lineDefault),
                        ),
                        child: _action(Icons.arrow_back_rounded, '继续会话', close),
                      ),
                      const SizedBox(height: QfSpacing.sm),
                      _action(
                        Icons.logout_rounded,
                        '退出并返回设备',
                        () => _perform(widget.onLeave),
                        danger: true,
                      ),
                    ] else ...[
                      if (widget.onHideKeyboard != null)
                        _action(
                          Icons.keyboard_hide_outlined,
                          '收起系统键盘',
                          () => _perform(widget.onHideKeyboard!),
                        ),
                      _action(
                        widget.fullscreen
                            ? Icons.fullscreen_exit_rounded
                            : Icons.fullscreen_rounded,
                        widget.fullscreen ? '退出全屏' : '全屏显示',
                        () => _perform(widget.onFullscreen),
                      ),
                      _action(
                        Icons.speed_rounded,
                        widget.perf.quality == SessionQuality.low
                            ? '恢复标准采样'
                            : '降低探针采样频率',
                        () => _perform(widget.onSampling),
                      ),
                      _action(
                        Icons.logout_rounded,
                        '退出会话',
                        () => _show(_Panel.leave),
                        danger: true,
                      ),
                      Divider(color: p.lineDefault, height: QfSpacing.lg),
                      Padding(
                        padding: const EdgeInsets.all(QfSpacing.sm),
                        child: Text(
                          widget.perf.hudText(),
                          style: QfType.meta13(p.textSecondary),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _action(
    IconData icon,
    String label,
    VoidCallback press, {
    bool danger = false,
  }) {
    final p = widget.palette;
    final color = danger ? p.danger : p.textPrimary;
    return Semantics(
      button: true,
      child: InkWell(
        onTap: _guard(press),
        borderRadius: BorderRadius.circular(QfRadius.md),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: _target),
          child: Padding(
            padding: const EdgeInsets.all(QfSpacing.sm),
            child: Row(
              children: [
                Icon(icon, color: color, size: 22),
                const SizedBox(width: QfSpacing.md),
                Expanded(
                  child: Text(
                    label,
                    style: QfType.body14(color, w: FontWeight.w500),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
