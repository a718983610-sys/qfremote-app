import 'package:flutter/material.dart';

import 'theme.dart';

/// A8：QfToolbar 已删除（2026-11-13）——坐实死代码，零生产调用方；
/// 主框架用的是 frame.dart 的 QfAppHeader。不要复活本文件里的旧工具栏：
/// 其状态点落在亮蓝工具栏上对比度只有 1.40–1.86，且自带第二套 8 项菜单，
/// 与现役 12 项菜单漂移。本文件现只剩生产仍在用的 WatchdogStatusLine。
/// 工具栏下方的看护状态行：只在断线重连时出现一行小字，连上自动消失
/// （与 Windows 版同一口径：不弹窗、不踢回登录页）。
class WatchdogStatusLine extends StatelessWidget {
  final bool visible;
  final QfPalette palette;
  const WatchdogStatusLine({super.key, required this.visible, required this.palette});

  @override
  Widget build(BuildContext context) {
    // 22dp 是单行下限而非裁切框。收起立即移除旧提示及其读屏节点。
    final child = visible
      ? DecoratedBox(
          decoration: BoxDecoration(
            color: palette.statusLineColor,
            border: Border(bottom: BorderSide(color: palette.lineDefault)),
          ),
          child: ConstrainedBox(
            constraints: const BoxConstraints(
              minWidth: double.infinity,
              minHeight: 22,
            ),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: QfScale.sp2),
              child: Semantics(
                liveRegion: true,
                child: Text(
                  '连接断开，正在重连…',
                  textAlign: TextAlign.center,
                  style: QfType.meta12(palette.onCard),
                ),
              ),
            ),
          ),
        )
      : const SizedBox(width: double.infinity, height: 0);
    // Duration.zero 的 AnimatedSize 在尺寸改变的布局回调内会同步通知
    // RenderObject，导致同帧重复布局。减动时直接替换子树，不启动控制器。
    if (QfMotion.isReducedMotion(context)) return child;
    return AnimatedSize(
      alignment: Alignment.topCenter,
      duration: visible ? QfMotion.d3 : QfMotion.d1,
      curve: visible ? QfMotion.eS : QfMotion.eX,
      child: child,
    );
  }
}
