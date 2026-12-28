import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../build_info.dart';
import '../core/constants.dart';
import '../core/manifest.dart';
import '../core/update_policy.dart';
import '../services/points.dart';
import '../services/probe.dart';
import 'core/action_row.dart';
import 'qf_icons.dart';
import 'reduced_motion.dart';
import 'theme.dart';
import 'update_attempt.dart';

/// 关于面板需要的外部能力（由主页注入，面板本身不直接碰 WebView）。
class AboutDeps {
  final String currentVersion;
  final QfPalette palette;
  final Future<ProbeResult> Function() probeNow;
  final Future<ReleaseEntry?> Function() checkUpdate; // 有更高版本时返回条目（主页已同步徽标/待更新）

  /// 四态检查（H-2）：区分失败/清单不完整/真最新/有新版，关于页据此
  /// 如实显示，不再把失败渲染成「已经是最新版」。未注入时回落旧
  /// checkUpdate 口径（仅未注入的测试替身场景）。
  final Future<AboutUpdateResult> Function()? checkUpdateDetail;
  final Future<File> Function(ReleaseEntry entry, void Function(int, int?, int?) onProgress) download;
  final Future<void> Function(File file) openInstaller;
  final Future<String> Function() diagnosticsText;

  /// 积分/使用时长取数（2.2.0）：取不到返回 null，两行显示「—」。
  final Future<PointsInfo?> Function()? fetchPoints;

  const AboutDeps({
    required this.currentVersion,
    required this.palette,
    required this.probeNow,
    required this.checkUpdate,
    this.checkUpdateDetail,
    required this.download,
    required this.openInstaller,
    required this.diagnosticsText,
    this.fetchPoints,
  });
}

Future<void> showQfAboutDialog(BuildContext context, AboutDeps deps) {
  return showQfDialog<void>(
    context: context,
    builder: (context) => _AboutDialog(deps: deps),
  );
}

class _AboutDialog extends StatefulWidget {
  final AboutDeps deps;
  const _AboutDialog({required this.deps});

  @override
  State<_AboutDialog> createState() => _AboutDialogState();
}

class _AboutDialogState extends State<_AboutDialog> {
  bool _copyingDiagnostics = false;
  PointsInfo? _points;
  String? _probeText;
  bool _probing = false;
  ReleaseEntry? _entry;
  String? _updateText;
  bool _checking = false;
  UpdateAttempt? _attempt;

  @override
  void initState() {
    super.initState();
    _loadPoints();
  }

  Future<void> _loadPoints() async {
    final fetch = widget.deps.fetchPoints;
    if (fetch == null) return;
    final info = await fetch();
    if (!mounted) return;
    setState(() => _points = info);
  }

  Future<void> _probe() async {
    setState(() => _probing = true);
    final r = await widget.deps.probeNow();
    if (!mounted) return;
    setState(() {
      _probing = false;
      _probeText = r.describe();
    });
  }

  bool get _busy => _checking || _attempt?.pending == true || _attempt?.opening == true;

  Future<void> _check() async {
    if (_busy) return;
    final previous = _attempt;
    setState(() {
      _checking = true;
      _updateText = null;
      _entry = null;
      _attempt = null;
    });
    try {
      final detail = widget.deps.checkUpdateDetail;
      final AboutUpdateResult result;
      if (detail != null) {
        result = await detail();
      } else {
        final entry = await widget.deps.checkUpdate();
        // 旧接口的 null 不足以证明已是最新版。
        result = entry == null
            ? AboutUpdateResult.manifestIncomplete()
            : AboutUpdateResult.available(entry);
      }
      if (!mounted) return;
      setState(() {
        _checking = false;
        _entry = result.entry;
        _updateText = updateCheckText(result);
        if (previous != null && previous.verified != null && previous.matches(result.entry)) {
          previous.openError = null;
          _attempt = previous;
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _checking = false;
        _updateText = '暂时无法确认更新状态，请稍后重试。';
      });
    }
  }

  Future<void> _download() async {
    final entry = _entry;
    if (entry == null || _busy || _attempt?.verified != null) return;
    final attempt = UpdateAttempt(entry);
    setState(() => _attempt = attempt);
    bool current() => mounted && identical(_attempt, attempt) && attempt.pending;
    try {
      final file = await widget.deps.download(entry, (received, total, _) {
        if (!current()) return;
        setState(() => attempt.progress(received, total));
      });
      if (!current()) return;
      setState(() => attempt.verified = file);
    } catch (e) {
      if (!current()) return;
      setState(() => attempt.error = UpdateAttempt.failure(e));
    }
  }

  Future<void> _copyDiag() async {
    bool active() => mounted && ModalRoute.of(context)?.isCurrent == true;
    if (_copyingDiagnostics || !active()) return;
    setState(() => _copyingDiagnostics = true);
    void notice(String message) {
      if (!active()) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
    }

    try {
      final text = await widget.deps.diagnosticsText();
      // 退出或覆盖对话框后，不再发出先前的剪贴板写请求。
      if (!active()) return;
      if (text.trim().isEmpty) {
        notice('没有可复制的诊断信息。');
        return;
      }
      await Clipboard.setData(ClipboardData(text: text));
      notice('诊断信息已复制');
    } catch (_) {
      notice('未能复制诊断信息，请重试。');
    } finally {
      if (mounted) setState(() => _copyingDiagnostics = false);
    }
  }

  Widget _infoRow(QfPalette p, String label, String value) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: LayoutBuilder(builder: (context, constraints) {
        final labelText = Text(label,
            style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs13));
        final valueText = Text(value,
            softWrap: true,
            style: TextStyle(color: p.onCard, fontSize: QfScale.fs14, fontWeight: FontWeight.w600));
        final largeText = MediaQuery.textScalerOf(context).scale(13) > 19.5;
        if (constraints.maxWidth < 220 || largeText) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [labelText, const SizedBox(height: 4), valueText],
          );
        }
        return Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(width: 76, child: labelText),
            const SizedBox(width: 8),
            Expanded(child: valueText),
          ],
        );
      }),
    );
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.deps;
    final p = d.palette;
    final attempt = _attempt;
    final error = attempt?.error ?? attempt?.openError;
    final primaryStyle = FilledButton.styleFrom(
      backgroundColor: p.brand,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(QfScale.radiusMd)),
    );
    final ghostStyle = OutlinedButton.styleFrom(
      foregroundColor: p.onCard,
      side: BorderSide(color: p.tileBorder),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(QfScale.radiusMd)),
    );
    final check = MergeSemantics(
      child: QfButtonTapTarget(child: OutlinedButton.icon(
        onPressed: _busy ? null : _check,
        style: ghostStyle,
        icon: const QfIcon(QfIconKind.download, size: 18),
        label: Text(_checking ? '检查中…' : '检查更新'),
      )),
    );
    final ready = attempt?.verified != null;
    final action = MergeSemantics(
      child: QfButtonTapTarget(child: FilledButton.icon(
        onPressed: _busy ? null : () {
          if (!mounted || !identical(_attempt, attempt)) return;
          if (attempt == null || !ready) {
            _download();
            return;
          }
          attempt.open(d.openInstaller, () {
            if (mounted && identical(_attempt, attempt)) setState(() {});
          });
        },
        style: primaryStyle,
        icon: QfIcon(ready ? QfIconKind.installPhone : QfIconKind.download, size: 18),
        label: Text(ready
            ? (attempt!.opening ? '正在打开…' : '打开安装包')
            : (attempt?.pending == true ? '下载中…' : '下载更新')),
      )),
    );
    return Dialog(
      backgroundColor: p.cardColor,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(QfScale.radiusLg)),
      insetPadding: const EdgeInsets.symmetric(horizontal: 24, vertical: 24),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 18, 20, 14),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Container(
                    width: 44,
                    height: 44,
                    padding: const EdgeInsets.all(3),
                    decoration: BoxDecoration(
                      color: p.tileFill,
                      borderRadius: BorderRadius.circular(QfScale.radiusMd),
                      border: Border.all(color: p.tileBorder),
                    ),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(QfScale.radiusMd),
                      child: Image.asset('assets/icon.png', fit: BoxFit.cover),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('QFRemote',
                            style: TextStyle(color: p.onCard, fontSize: QfScale.fs20, fontWeight: FontWeight.w600)),
                        const SizedBox(height: 2),
                        Text('关于', style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs12)),
                      ],
                    ),
                  ),
                  IconButton(
                    onPressed: () => Navigator.of(context).pop(),
                    icon: Icon(Icons.close, size: 19, color: p.onCardDim),
                    style: IconButton.styleFrom(
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(QfScale.radiusMd)),
                    ),
                    tooltip: '关闭',
                  ),
                ],
              ),
              const SizedBox(height: 10),
              _infoRow(p, '当前版本', 'v${displayVersion(d.currentVersion)}'),
              Divider(height: 1, color: p.tileBorder),
              _infoRow(p, '构建日期', kBuildDate),
              Divider(height: 1, color: p.tileBorder),
              _infoRow(p, '服务器', kServerOrigin),
              Divider(height: 1, color: p.tileBorder),
              _infoRow(p, '使用时长', _points?.displayText ?? '—'),
              Divider(height: 1, color: p.tileBorder),
              _infoRow(p, '我的积分', _points?.points == null ? '—' : '${_points!.points} 分'),
              const SizedBox(height: 14),
              if (_probeText != null) ...[
                Text(_probeText!, style: TextStyle(color: p.onCard, fontSize: QfScale.fs13)),
                const SizedBox(height: 8),
              ],
              QfButtonTapTarget(child: FilledButton.icon(
                onPressed: _probing ? null : _probe,
                style: primaryStyle,
                icon: const QfIcon(QfIconKind.probe, size: 18),
                label: Text(_probing ? '检查中…' : '检查服务器状态'),
              )),
              const SizedBox(height: 16),
              if (_updateText != null) ...[
                Semantics(
                  liveRegion: true,
                  child: Text(_updateText!, style: TextStyle(color: p.onCard, fontSize: QfScale.fs13)),
                ),
                const SizedBox(height: 6),
              ],
              if (_entry != null && _entry!.notes.isNotEmpty)
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  decoration: BoxDecoration(
                    color: p.iconChipColor,
                    borderRadius: BorderRadius.circular(QfScale.radiusMd),
                    border: Border.all(color: p.cardBorder),
                  ),
                  child: Text(_entry!.notes,
                      style: TextStyle(color: p.onCard, fontSize: QfScale.fs13, height: 1.5)),
                ),
              if (attempt != null && (attempt.pending || ready)) ...[
                const SizedBox(height: 12),
                ClipRRect(
                  borderRadius: BorderRadius.circular(4),
                  child: QfLoadingBar(
                    // 总大小未知时给不确定进度，不假装冻在 0%
                    // （reduced motion 下不定条改静止空轨，见 QfLoadingBar）。
                    value: attempt.percent == null ? null : attempt.percent! / 100,
                    minHeight: 8,
                    // 6 项定夺②：轨道不用 20% 半透明次级字（会渲染出第 7 个
                    // 灰阶），改实色卡片边框（本页已计数）。
                    backgroundColor: p.cardBorder,
                    color: p.brand,
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  attempt.status,
                  style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs12),
                ),
              ],
              if (error != null) ...[
                const SizedBox(height: 8),
                Semantics(
                  liveRegion: true,
                  child: QfErrorLine(palette: p, text: error),
                ),
              ],
              const SizedBox(height: 12),
              if (_entry == null)
                check
              else
                QfActionRow(content: check, action: action),
              const SizedBox(height: 10),
              QfButtonTapTarget(child: OutlinedButton.icon(
                onPressed: _copyingDiagnostics ? null : _copyDiag,
                style: ghostStyle,
                icon: const Icon(Icons.copy_all_outlined, size: 18),
                label: Text(_copyingDiagnostics ? '正在准备诊断…' : '复制诊断信息'),
              )),
              Align(
                alignment: Alignment.centerRight,
                child: QfButtonTapTarget(child: TextButton(
                  onPressed: () => Navigator.of(context).pop(),
                  style: TextButton.styleFrom(foregroundColor: p.onCardDim),
                  child: const Text('关闭'),
                )),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
