import 'package:flutter/material.dart';

import '../theme.dart';

/// 文字操作仍是可聚焦的原生按钮。将上下边带并入同一个读屏和点击目标。
class QfTextAction extends StatelessWidget {
  const QfTextAction({super.key, required this.onPressed, required this.child});

  final VoidCallback? onPressed;
  final Text child;

  @override
  Widget build(BuildContext context) => MergeSemantics(
    child: QfButtonTapTarget(
      child: TextButton(
        style: const ButtonStyle(
          minimumSize: WidgetStatePropertyAll(
            Size(QfScale.minTouch, QfScale.buttonVisualHeight),
          ),
          visualDensity: VisualDensity.standard,
          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        ),
        onPressed: onPressed,
        child: child,
      ),
    ),
  );
}
