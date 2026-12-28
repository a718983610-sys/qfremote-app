import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/manifest.dart';
import 'core/widgets.dart';
import 'reduced_motion.dart';
import 'theme.dart';
import 'update_attempt.dart';

/// 强制更新页（全家统一更新政策：退出重进时命中待更新 → 先更新才进软件）。
/// 没有关闭、没有跳过：只有「立即更新」→ 进度 → 验完出「打开安装包」。
/// 唯一例外是决策 #43 定版出口：下载失败时给出「下载失败？先进入软件，
/// 下次再更新」——能更时拦死、更不了时不锁死人；放行仅限本次会话，
/// 待更新标记保留，下次启动仍会拦（与 Windows 墙、网页端同口径）。
class ForceUpdateView extends StatefulWidget {
  final QfPalette palette;
  final String currentVersion;
  final ReleaseEntry entry;
  final Future<File> Function(ReleaseEntry entry, void Function(int, int?, int?) onProgress) download;
  final Future<void> Function(File file) openInstaller;

  /// 决策 #43：下载失败时的放行出口（仅失败态显示）。为空时不显示。
  final VoidCallback? onSkipOnce;

  const ForceUpdateView({
    super.key,
    required this.palette,
    required this.currentVersion,
    required this.entry,
    required this.download,
    required this.openInstaller,
    this.onSkipOnce,
  });

  @override
  State<ForceUpdateView> createState() => _ForceUpdateViewState();
}

class _ForceUpdateViewState extends State<ForceUpdateView> {
  // C §2.2 超时阈值（F-A5 返工）：8s 无进展、15s 总超时。
  static const _noProgressTimeout = Duration(seconds: 8);
  static const _totalTimeout = Duration(seconds: 15);

  UpdateAttempt? _attempt;
  int _elapsedMs = 0;
  int _lastProgressMs = 0;
  String? _timeoutNote;
  Timer? _watchdog;

  @override
  void didUpdateWidget(ForceUpdateView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_attempt != null && !_attempt!.matches(widget.entry)) {
      _watchdog?.cancel();
      _attempt = null;
      _timeoutNote = null;
    }
  }

  @override
  void dispose() {
    _watchdog?.cancel();
    super.dispose();
  }

  bool _pending(UpdateAttempt attempt) =>
      mounted && identical(_attempt, attempt) && attempt.pending;

  void _startWatchdog(UpdateAttempt attempt) {
    _watchdog?.cancel();
    _watchdog = Timer.periodic(const Duration(milliseconds: 500), (timer) {
      if (!_pending(attempt)) {
        timer.cancel();
        return;
      }
      // tick 计入进程暂挂期间错过的周期；不重放旧请求的计时器。
      _elapsedMs = timer.tick * 500;
      if (_elapsedMs >= _totalTimeout.inMilliseconds) {
        timer.cancel();
        setState(() {
          _timeoutNote = null;
          attempt.error = '下载超时：15 秒内未完成，请检查网络后重试。';
        });
        return;
      }
      if (_timeoutNote == null &&
          _elapsedMs - _lastProgressMs >= _noProgressTimeout.inMilliseconds) {
        setState(() {
          _timeoutNote = attempt.awaitingCheck
              ? '已 8 秒未收到核对结果，仍在等待…'
              : '已 8 秒无下载进展，正在等待网络…如持续无进展，将在 15 秒时超时。';
        });
      }
    });
  }

  Future<void> _startDownload() async {
    if (_attempt?.pending == true || _attempt?.verified != null) return;
    final attempt = UpdateAttempt(widget.entry);
    setState(() {
      _attempt = attempt;
      _timeoutNote = null;
      _elapsedMs = 0;
      _lastProgressMs = 0;
    });
    _startWatchdog(attempt);
    try {
      final file = await widget.download(attempt.entry, (received, total, _) {
        if (!_pending(attempt)) return;
        setState(() {
          if (attempt.progress(received, total)) {
            _lastProgressMs = _elapsedMs;
            _timeoutNote = null;
          }
        });
      });
      if (!_pending(attempt)) return;
      _watchdog?.cancel();
      setState(() {
        _timeoutNote = null;
        attempt.verified = file;
      });
    } catch (e) {
      if (!_pending(attempt)) return;
      _watchdog?.cancel();
      setState(() {
        _timeoutNote = null;
        attempt.error = UpdateAttempt.failure(e);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.palette;
    final attempt = _attempt;
    final ready = attempt?.verified != null;
    final downloading = attempt?.pending == true;
    final error = attempt?.error;
    return PopScope(
      canPop: false,
      child: Container(
        color: p.pageColor,
        // 安全区＋可滚动：小屏/横屏/长更新说明时卡片不进刘海区、不被手势条压、不溢出
        child: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              child: Container(
            margin: const EdgeInsets.symmetric(horizontal: 28),
            // A6 定夺：全屏状态卡内边距统一 24（原 26／30／26／26）。
            padding: EdgeInsets.all(QfScale.statusCardPadding),
            decoration: BoxDecoration(
              color: p.cardColor,
              borderRadius: BorderRadius.circular(QfScale.radiusMd),
              border: Border.all(color: p.cardBorder),
              boxShadow: p.cardShadow,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Center(
                  child: Container(
                    width: 60,
                    height: 60,
                    padding: const EdgeInsets.all(4),
                    decoration: BoxDecoration(
                      color: p.tileFill,
                      // W4 M 档：60／圆角 14／padding 4／内图 10。
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(color: p.tileBorder),
                    ),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(10),
                      child: Image.asset('assets/icon.png', fit: BoxFit.cover),
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                Center(
                  // 定夺 §2.1：页面标题 24/32；24/14=1.71。
                  child: Text('需要更新',
                      style: TextStyle(color: p.onCard, fontSize: QfScale.fs24, fontWeight: FontWeight.w600)),
                ),
                const SizedBox(height: 8),
                Center(
                  child: Text(
                    '从 v${widget.currentVersion} 更新到 v${widget.entry.version}',
                    style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs14),
                  ),
                ),
                if (widget.entry.notes.isNotEmpty) ...[
                  const SizedBox(height: 14),
                  Text(widget.entry.notes,
                      style: TextStyle(color: p.onCard, fontSize: QfScale.fs14, height: 1.55)),
                ],
                const SizedBox(height: 20),
                if (attempt != null && (downloading || ready)) ...[
                  QfStageLoading(
                    palette: p,
                    percent: attempt.percent,
                    timeoutNote: _timeoutNote,
                    stages: [
                      QfStage(
                        '下载安装包',
                        ready || attempt.awaitingCheck
                            ? QfStageState.done
                            : QfStageState.active,
                        elapsedSeconds: _elapsedMs / 1000,
                      ),
                      QfStage(
                        '完整性核对',
                        ready ? QfStageState.done : QfStageState.waiting,
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Center(
                    child: Text(
                      attempt.status,
                      style: QfType.tabular(QfType.meta12(p.textSecondary)),
                    ),
                  ),
                  const SizedBox(height: 14),
                ],
                if (error != null) ...[
                  // C §2.5：错误行 6px 红点＋文案＋复制错误信息；
                  // 错误码：下载回调未返回结构化错误码，显示 —，不编造。
                  Semantics(
                    liveRegion: true,
                    child: QfErrorLine(palette: p, text: '$error 错误码：—。'),
                  ),
                  const SizedBox(height: 8),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: QfButtonTapTarget(child: TextButton(
                      onPressed: () async {
                        await Clipboard.setData(
                            ClipboardData(text: error));
                        if (context.mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(content: Text('错误信息已复制。')),
                          );
                        }
                      },
                      child: const Text('复制错误信息'),
                    )),
                  ),
                  const SizedBox(height: 12),
                ],
                if (attempt?.openError != null)
                  Semantics(
                    liveRegion: true,
                    child: QfErrorLine(palette: p, text: attempt!.openError!),
                  ),
                if (attempt != null && ready)
                  QfButton(
                    palette: p,
                    label: attempt.opening ? '正在打开…' : '打开安装包',
                    onPressed: attempt.opening ? null : () {
                      if (!mounted || !identical(attempt, _attempt)) return;
                      attempt.open(widget.openInstaller, () {
                        if (mounted && identical(attempt, _attempt)) setState(() {});
                      });
                    },
                  )
                else
                  QfButton(
                    palette: p,
                    onPressed: downloading ? null : _startDownload,
                    label: downloading ? '下载中…' : (error != null ? '重新下载更新' : '立即更新'),
                  ),
                if (error != null && widget.onSkipOnce != null) ...[
                  const SizedBox(height: 4),
                  QfButtonTapTarget(child: TextButton(
                    onPressed: () {
                      if (mounted && identical(attempt, _attempt)) widget.onSkipOnce?.call();
                    },
                    child: Text('下载失败？先进入软件，下次再更新',
                        style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs13)),
                  )),
                ],
                const SizedBox(height: 6),
                Center(
                  child: Text('更新完成后重新打开软件即可使用',
                      style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs12)),
                ),
              ],
              ),
            ),
          ),
        ),
      ),
      ),
    );
  }
}
