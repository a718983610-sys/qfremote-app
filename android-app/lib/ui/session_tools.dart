import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app/design_tokens.dart';
import '../core/session_display.dart';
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
    this.readDisplay,
    this.displayEpoch = 0,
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
  final Future<SessionDisplaySnapshot?> Function()? readDisplay;
  final int displayEpoch;

  @override
  State<QfSessionTools> createState() => QfSessionToolsState();
}

enum _Panel { closed, tools, display, dock, leave }

class QfSessionToolsState extends State<QfSessionTools> {
  static const _target = kMinInteractiveDimension;
  _Panel _panel = _Panel.closed;
  late bool _right = widget.initialDock.right;
  late double _fraction = widget.initialDock.fraction;
  Offset? _drag;
  final _trigger = FocusNode(debugLabel: 'session tools');
  final _close = FocusNode(debugLabel: 'close session tools');

  @override
  void didUpdateWidget(QfSessionTools oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.displayEpoch != oldWidget.displayEpoch ||
        (_panel == _Panel.display && widget.readDisplay == null)) {
      _panel = _Panel.closed;
      _drag = null;
    }
  }

  @override
  void dispose() {
    _trigger.dispose();
    _close.dispose();
    super.dispose();
  }

  void _show(_Panel next, {bool restore = true}) {
    setState(() {
      _drag = null;
      _panel = next;
    });
    if (!restore || widget.onHideKeyboard != null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _panel != next) return;
      if (next == _Panel.closed) {
        _trigger.requestFocus();
      } else {
        _close.requestFocus();
      }
    });
  }

  void dismiss() {
    if (_panel != _Panel.closed || _drag != null) {
      _show(_Panel.closed, restore: false);
    }
  }

  /// 系统返回只执行一个本地动作，永远不会直接结束已打开的会话。
  bool handleBack() {
    if (_panel == _Panel.display || _panel == _Panel.dock) {
      _show(_Panel.tools);
    } else if (_panel != _Panel.closed) {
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
    final gestures = MediaQuery.systemGestureInsetsOf(context);
    final safe = MediaQuery.paddingOf(context);
    // 外壳 SafeArea 已消耗部分系统边距。使用局部尺寸，IME 由 Scaffold
    // adjustResize 扣除一次，不能再减 viewInsets.bottom。
    return Stack(
      fit: StackFit.expand,
      children: [
        if (_panel != _Panel.closed)
          ModalBarrier(
            color: widget.palette.scrim,
            semanticsLabel: '收起会话工具',
            onDismiss: () => _show(_Panel.closed),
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
    void finish() {
      final value = _drag;
      if (value == null) return;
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
        onPanStart: (_) => setState(() => _drag = anchor),
        onPanUpdate: (event) {
          final old = _drag;
          if (old == null) return;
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
        onPanCancel: () => setState(() => _drag = null),
        onPanEnd: (_) => finish(),
        child: Material(
          color: p.surface0,
          elevation: 3,
          shadowColor: p.scrim,
          shape: CircleBorder(side: BorderSide(color: p.lineStrong)),
          child: SizedBox.square(
            dimension: _target,
            child: MergeSemantics(
              child: Semantics(
                hint: '可拖动停靠，也可打开后选择“移动工具球”',
                child: IconButton(
                  tooltip: '会话工具',
                  focusNode: _trigger,
                  onPressed: () => _show(_Panel.tools),
                  icon: Icon(Icons.tune_rounded, color: p.textPrimary),
                ),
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
    final display = _panel == _Panel.display;
    final title = switch (_panel) {
      _Panel.leave => '退出当前会话？',
      _Panel.display => '显示与输入状态',
      _Panel.dock => '工具球位置',
      _ => '会话工具',
    };
    void close() => _show(_Panel.closed);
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
                        IconButton(
                          tooltip: '关闭会话工具',
                          focusNode: _close,
                          onPressed: close,
                          icon: const Icon(Icons.close_rounded),
                        ),
                      ],
                    ),
                    if (display || _panel == _Panel.dock) ...[
                      if (display)
                        _DisplayDetails(
                          readDisplay: widget.readDisplay!,
                          keyboardUp: widget.onHideKeyboard != null,
                          palette: p,
                        )
                      else
                        LayoutBuilder(builder: _dockChoices),
                      _action(
                        Icons.arrow_back_rounded,
                        '返回工具',
                        () => _show(_Panel.tools),
                      ),
                    ] else if (leaving) ...[
                      Padding(
                        padding: const EdgeInsets.all(QfSpacing.sm),
                        child: Text(
                          '退出后返回设备列表。',
                          style: QfType.body14(p.textSecondary),
                        ),
                      ),
                      _action(Icons.arrow_back_rounded, '继续会话', close),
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
                      if (widget.readDisplay != null)
                        _action(
                          Icons.monitor_rounded,
                          '显示与输入状态',
                          () => _show(_Panel.display),
                        ),
                      _action(
                        Icons.speed_rounded,
                        widget.perf.quality == SessionQuality.low
                            ? '恢复标准采样'
                            : '降低探针采样频率',
                        () => _perform(widget.onSampling),
                      ),
                      _action(
                        Icons.open_with_rounded,
                        '移动工具球',
                        () => _show(_Panel.dock),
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

  // 无需拖动即可避开遮挡。这里只改变本机的相对停靠位，不在画布上接管手势。
  Widget _dockChoices(BuildContext context, BoxConstraints box) {
    final epoch = widget.displayEpoch;
    Widget choice(bool right, double y, String label, IconData icon) {
      final selected = right == _right && y == _fraction;
      return _action(selected ? Icons.check_rounded : icon, label, () {
        if (!context.mounted ||
            !mounted ||
            _panel != _Panel.dock ||
            widget.displayEpoch != epoch) {
          return;
        }
        _right = right;
        _fraction = y;
        _show(_Panel.closed);
        if (!selected) widget.onDock(right, y);
      }, selected: selected);
    }

    // 方向表示物理屏幕位置。大字或窄分屏下，整项换行而非缩小热区。
    final textWidth =
        MediaQuery.textScalerOf(context).scale(QfTextSize.body) * 2;
    final minCell = textWidth + 22 + QfSpacing.md + 2 * QfSpacing.sm;
    final width = box.maxWidth >= 2 * minCell ? box.maxWidth / 2 : box.maxWidth;
    return Wrap(
      textDirection: TextDirection.ltr,
      children: [
        for (final cell in [
          choice(false, 0, '左上', Icons.north_west_rounded),
          choice(true, 0, '右上', Icons.north_east_rounded),
          choice(false, .5, '左中', Icons.west_rounded),
          choice(true, .5, '右中', Icons.east_rounded),
          choice(false, 1, '左下', Icons.south_west_rounded),
          choice(true, 1, '右下', Icons.south_east_rounded),
        ])
          SizedBox(width: width, child: cell),
      ],
    );
  }

  Widget _action(
    IconData icon,
    String label,
    VoidCallback press, {
    bool danger = false,
    bool? selected,
  }) {
    final p = widget.palette;
    final color = danger ? p.danger : p.textPrimary;
    return Semantics(
      button: true,
      selected: selected,
      child: InkWell(
        onTap: press,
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

/// A single on-demand read, discarded with the panel, never a polling loop.
/// Rotation or IME changes invalidate CSS geometry until explicitly refreshed.
class _DisplayDetails extends StatefulWidget {
  const _DisplayDetails({
    required this.readDisplay,
    required this.palette,
    required this.keyboardUp,
  });

  final bool keyboardUp;

  final Future<SessionDisplaySnapshot?> Function() readDisplay;
  final QfPalette palette;

  @override
  State<_DisplayDetails> createState() => _DisplayDetailsState();
}

class _DisplayDetailsState extends State<_DisplayDetails> {
  Future<SessionDisplaySnapshot?>? _reading;
  ({Size size, double scale, EdgeInsets keyboard})? _metrics;

  @override
  void didUpdateWidget(_DisplayDetails oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.keyboardUp != oldWidget.keyboardUp) _reading = null;
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final metrics = (
      size: MediaQuery.sizeOf(context),
      scale: MediaQuery.devicePixelRatioOf(context),
      keyboard: MediaQuery.viewInsetsOf(context),
    );
    if (_metrics == null) {
      _reading = widget.readDisplay();
    } else if (metrics != _metrics) {
      _reading = null;
    }
    _metrics = metrics;
  }

  Widget _metric(String label, String value) {
    final p = widget.palette;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: QfSpacing.xs),
      child: Text.rich(
        TextSpan(
          text: label,
          style: QfType.body14(p.textSecondary),
          children: [
            TextSpan(
              text: value,
              style: QfType.tabular(
                QfType.body14(p.textPrimary, w: FontWeight.w500),
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.palette;
    final metrics = _metrics!;
    final size = metrics.size;
    return Padding(
      padding: const EdgeInsets.all(QfSpacing.sm),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _metric('本机窗口 ', '${size.width.round()} × ${size.height.round()} dp'),
          _metric('本机像素密度 ', '${metrics.scale.toStringAsFixed(2)} px/dp'),
          Divider(color: p.lineDefault, height: QfSpacing.xl),
          FutureBuilder<SessionDisplaySnapshot?>(
            future: _reading,
            builder: (_, snapshot) {
              final pending =
                  snapshot.connectionState == ConnectionState.waiting;
              final data = snapshot.connectionState == ConnectionState.done
                  ? snapshot.data
                  : null;
              final message = _reading == null
                  ? '窗口已变化，请重新读取。'
                  : pending
                  ? '正在读取当前画布…'
                  : '当前会话没有可核实的画布数据。';
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Semantics(
                    liveRegion: true,
                    child: data == null
                        ? Text(message, style: QfType.body14(p.textPrimary))
                        : Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              _metric(
                                '画布缓冲区 ',
                                '${data.width} × ${data.height} px',
                              ),
                              _metric(
                                '页面显示 ',
                                '${data.cssWidth} × ${data.cssHeight} CSS px',
                              ),
                              _metric(
                                '有效绘图：',
                                data.pictureObserved ? '已观察到' : '未确认',
                              ),
                              _metric('本端输入开关：', switch (data.localInput) {
                                true => '开启',
                                false => '未开启或不可用',
                                null => '未确认',
                              }),
                            ],
                          ),
                  ),
                  const SizedBox(height: QfSpacing.sm),
                  Text(
                    '仅显示本次读取结果，不能据此确认远端分辨率、DPI 或输入是否生效。',
                    style: QfType.meta13(p.textSecondary),
                  ),
                  const SizedBox(height: QfSpacing.sm),
                  QfButtonTapTarget(
                    child: TextButton.icon(
                      style: TextButton.styleFrom(
                        foregroundColor: p.textPrimary,
                      ),
                      onPressed: pending
                          ? null
                          : () {
                              final reading = widget.readDisplay();
                              setState(() {
                                _reading = reading;
                              });
                            },
                      icon: const Icon(Icons.refresh_rounded),
                      label: const Text('重新读取'),
                    ),
                  ),
                ],
              );
            },
          ),
        ],
      ),
    );
  }
}
