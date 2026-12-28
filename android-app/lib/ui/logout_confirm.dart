import 'package:flutter/material.dart';

import 'theme.dart';
import 'reduced_motion.dart';

/// 退出登录确认文案（站长 12:18 拟稿原文，逐字使用，不许改字）。
const String kLogoutConfirmText = '退出后将清除本机保存的登录信息，下次使用需重新登录。是否继续？';

/// 正式「退出登录」确认（追加十）：我的页与设置页共用同一弹窗、同
/// 一句文案、同一个退出收口——点确认才调 [onLogout]（主框架的手动退出
/// 收口：清会话/凭据/记住标记、置手动退出态），点取消什么都不发生。
Future<void> confirmAndLogout(
  BuildContext context, {
  required QfPalette palette,
  required VoidCallback onLogout,
}) async {
  // Ignore a second tap from a route already covered by a confirmation.
  if (!context.mounted || ModalRoute.of(context)?.isCurrent == false) return;
  final p = palette;
  void finish(BuildContext dialog, bool approved) {
    // The buttons can still exist briefly during the reverse animation.
    if (!dialog.mounted || ModalRoute.of(dialog)?.isCurrent != true) return;
    Navigator.of(dialog).pop(approved);
  }

  final ok = await showQfDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      scrollable: true,
      backgroundColor: p.cardColor,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(QfScale.radiusLg)),
      title: Text('退出账号',
          style: TextStyle(color: p.onCard, fontSize: QfScale.fs16, fontWeight: FontWeight.w600)),
      content: Text(kLogoutConfirmText,
          style: TextStyle(color: p.onCard, fontSize: QfScale.fs14, height: 1.5)),
      actions: [
        QfButtonTapTarget(child: TextButton(
          autofocus: true,
          onPressed: () => finish(ctx, false),
          child: Text('取消', style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs14)),
        )),
        QfButtonTapTarget(child: TextButton(
          onPressed: () => finish(ctx, true),
          child: Text('退出',
              style: TextStyle(
                  color: p.danger,
                  fontSize: QfScale.fs14,
                  fontWeight: FontWeight.w600)),
        )),
      ],
    ),
  );
  if (ok == true && context.mounted && ModalRoute.of(context)?.isCurrent != false) {
    onLogout();
  }
}
