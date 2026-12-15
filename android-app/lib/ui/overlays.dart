import 'dart:async';

import 'package:flutter/material.dart';

import 'core/widgets.dart';
import 'theme.dart';
import 'reduced_motion.dart';

/// 启动画面（家族语言：平涂黑白底＋白色图标托＋主色进度条），
/// 控制台首屏加载完才退场（最短停留与 Windows 版同为 850ms，在主页逻辑里控制）。
class SplashView extends StatelessWidget {
  final QfPalette palette;
  final String version;

  /// 附加小字（如自动恢复登录中），为空不显示。
  final String? note;

  /// 恢复进行中时的取消入口（2.4.5 A7/B14）：点后取消恢复、直接露登录页。
  final VoidCallback? onCancelRecovery;

  const SplashView({
    super.key,
    required this.palette,
    required this.version,
    this.note,
    this.onCancelRecovery,
  });

  @override
  Widget build(BuildContext context) {
    return BlockSemantics(
      child: FocusScope(
        autofocus: true,
        child: Focus(
          autofocus: true,
          includeSemantics: false,
          child: Container(
      color: palette.pageColor,
      child: SafeArea(
        child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              // W4 L 档：88／圆角 14／padding 5／内图 10（与 Windows 启动屏同档）。
              width: 88,
              height: 88,
              padding: const EdgeInsets.all(5),
              decoration: BoxDecoration(
                // 品牌标牌面：浅色底黑牌、深色底白牌（与 Windows 壳同一口径）
                // 定夺修订：圆角 24／20 超出弹窗档（14–16），改外 16／内 12。
                color: palette.tileFill,
                borderRadius: BorderRadius.circular(14),
              ),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(10),
                child: Image.asset('assets/icon.png', fit: BoxFit.cover),
              ),
            ),
            const SizedBox(height: 20),
            Text(
              'QFRemote',
              style: TextStyle(
                color: palette.onCard,
                fontSize: QfScale.fs29,
                fontWeight: FontWeight.w600,
                letterSpacing: 1.2,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              '远程控制',
              style: TextStyle(
                color: palette.onCardDim,
                fontSize: QfScale.fs14,
                letterSpacing: 5,
              ),
            ),
            const SizedBox(height: 30),
            Container(
              width: 168,
              height: 5,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(3),
                color: palette.lineHover,
              ),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(3),
                // 6 项定夺⑤：启动条走 QfLoadingBar（reduced motion 时不定条
                // 改静止空轨）；轨道色 lineHover 在此为静态底轨（深 #27272A＝
                // 卡片边框、浅 #A1A1AA），计入灰阶清单，不属瞬时态。
                child: QfLoadingBar(
                  backgroundColor: Colors.transparent,
                  color: palette.brand,
                ),
              ),
            ),
            if (note != null) ...[
              const SizedBox(height: 14),
              Text(
                note!,
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: palette.onCardDim,
                  fontSize: QfScale.fs13,
                ),
              ),
            ],
            if (onCancelRecovery != null) ...[
              const SizedBox(height: 18),
              QfOutlinedButton(
                palette: palette,
                label: '取消恢复，直接登录',
                onPressed: onCancelRecovery,
              ),
            ],
            const SizedBox(height: 26),
            Text('v${displayVersion(version)}',
                style: TextStyle(
                  color: palette.onCardDim,
                  fontSize: QfScale.fs12,
                )),
          ],
        ),
        ),
        ),
      ),
          ),
        ),
      ),
    );
  }
}

/// 页面失败与离线共用根层卡片，避免窄分屏、大字、底部手势区遮住操作。
class _PageErrorCard extends StatelessWidget {
  const _PageErrorCard({
    required this.palette,
    required this.title,
    required this.detail,
    required this.action,
    this.footnote,
    this.showBrand = false,
    this.announceChanges = false,
  });

  final QfPalette palette;
  final String title;
  final String detail;
  final String? footnote;
  final bool showBrand;
  final bool announceChanges;
  final Widget action;

  @override
  Widget build(BuildContext context) => BlockSemantics(
    child: FocusScope(
      autofocus: true,
      child: Focus(
        autofocus: true,
        includeSemantics: false,
        child: ColoredBox(
      color: palette.pageColor,
      child: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
            child: Container(
              constraints: const BoxConstraints(maxWidth: 480),
              padding: const EdgeInsets.all(QfScale.statusCardPadding),
              decoration: BoxDecoration(
                color: palette.cardColor,
                borderRadius: BorderRadius.circular(QfScale.radiusMd),
                border: Border.all(color: palette.cardBorder),
                boxShadow: palette.cardShadow,
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (showBrand) ...[
                    Container(
                      width: 60,
                      height: 60,
                      padding: const EdgeInsets.all(4),
                      decoration: BoxDecoration(
                        color: palette.tileFill,
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(color: palette.tileBorder),
                      ),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(10),
                        child: Image.asset(
                          'assets/icon.png',
                          fit: BoxFit.cover,
                        ),
                      ),
                    ),
                    const SizedBox(height: 16),
                  ],
                  Semantics(
                    header: true,
                    child: Text(
                      title,
                      textAlign: TextAlign.center,
                      style: QfType.title24(palette.onCard),
                    ),
                  ),
                  const SizedBox(height: 8),
                  Semantics(
                    // 不逐秒播报倒计时。
                    liveRegion: announceChanges,
                    child: Text(
                      detail,
                      textAlign: TextAlign.center,
                      style: QfType.body14(palette.textSecondary),
                    ),
                  ),
                  if (footnote != null) ...[
                    const SizedBox(height: 8),
                    Text(
                      footnote!,
                      textAlign: TextAlign.center,
                      style: QfType.tabular(
                        QfType.meta12(palette.textSecondary),
                      ),
                    ),
                  ],
                  const SizedBox(height: 20),
                  action,
                ],
              ),
            ),
          ),
        ),
      ),
        ),
      ),
    ),
  );
}

/// 主框 404。loadUrl 的返回只能说明指令结束，不能证明页面加载成功。
/// 撤卡由主框 onLoadStop 决定；等待超时只恢复按钮，不自动重发。
class PageNotFoundView extends StatefulWidget {
  const PageNotFoundView({
    super.key,
    required this.palette,
    required this.onRetry,
  });
  final QfPalette palette;
  final Future<void>? Function() onRetry;

  @override
  State<PageNotFoundView> createState() => _PageNotFoundViewState();
}

class _PageNotFoundViewState extends State<PageNotFoundView> {
  Timer? _pending;
  String _detail = '要打开的页面不存在或已被删除。重试将重新打开控制台。';

  @override
  void dispose() {
    _pending?.cancel();
    super.dispose();
  }

  Future<void> _retry() async {
    if (_pending != null) return;
    late final Timer attempt;
    void fail(String message) {
      if (!mounted || _pending != attempt) return;
      attempt.cancel();
      setState(() {
        _pending = null;
        _detail = message;
      });
    }

    attempt = Timer(
      const Duration(seconds: 15),
      () => fail('未能确认页面加载结果，请稍后重试。'),
    );
    setState(() {
      _pending = attempt;
      _detail = '正在等待页面加载…';
    });
    try {
      final request = widget.onRetry();
      if (request == null) {
        fail('页面暂未就绪，请稍后重试。');
        return;
      }
      await request;
    } catch (_) {
      fail('未能重新加载页面，请稍后重试。');
    }
  }

  @override
  Widget build(BuildContext context) => _PageErrorCard(
    palette: widget.palette,
    title: '页面不存在（HTTP 404）',
    announceChanges: true,
    detail: _detail,
    action: QfButton(
      palette: widget.palette,
      label: _pending == null ? '重试' : '正在重试…',
      onPressed: _pending == null ? _retry : null,
    ),
  );
}

/// 剩余秒数归零到下一轮排程之间是实际检测阶段，不显示“0 秒后”。
class OfflineView extends StatelessWidget {
  final QfPalette palette;
  final int secondsLeft;
  final VoidCallback onRetryNow;
  final bool autoRetryStopped;
  final int? attempts;

  const OfflineView({
    super.key,
    required this.palette,
    required this.secondsLeft,
    required this.onRetryNow,
    this.autoRetryStopped = false,
    this.attempts,
  });

  @override
  Widget build(BuildContext context) => _PageErrorCard(
    palette: palette,
    showBrand: true,
    title: '无法连接服务器',
    detail: autoRetryStopped
        ? '已停止自动重试，请检查网络后点立即重试'
        : secondsLeft > 0
        ? '将在 $secondsLeft 秒后自动重试，也可以立即重试。'
        : '正在检查服务器连接…',
    footnote: '已尝试：自动重试 ${attempts ?? '—'} / 10 次。错误码：—。',
    action: QfButton(palette: palette, label: '立即重试', onPressed: onRetryNow),
  );
}
