import 'package:flutter/material.dart';

import '../../app/design_tokens.dart';

/// 可以与按钮／数值并排的正文。按卡片实际可用宽度而非整屏宽度判断，
/// 保留主壳断点。短边不足约 17 个正文字宽时上下排列，不缩小系统字体。
class QfActionRow extends StatelessWidget {
  const QfActionRow({
    super.key,
    required this.content,
    required this.action,
    this.wrapValue = false,
  });

  final Widget content;
  final Widget action;

  /// 数值可能比整行还长。并排时限制其宽度，保留左侧标题的空间。
  final bool wrapValue;

  @override
  Widget build(BuildContext context) {
    final em = MediaQuery.textScalerOf(context).scale(16);
    return LayoutBuilder(
      builder: (context, constraints) {
        final stacked = constraints.maxWidth < 17 * em;
        // 切换时保留同一个 Flex 和字段子树：旋转或改变字号不丢输入焦点。
        return Flex(
          direction: stacked ? Axis.vertical : Axis.horizontal,
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: stacked
              ? CrossAxisAlignment.stretch
              : CrossAxisAlignment.center,
          children: [
            Expanded(flex: stacked ? 0 : 1, child: content),
            SizedBox(
              width: stacked ? null : QfSpacing.md,
              height: stacked ? QfSpacing.sm : null,
            ),
            ConstrainedBox(
              constraints: BoxConstraints(
                // A non-flex child in a horizontal Flex otherwise receives
                // unbounded width. Long action labels must not consume the
                // entire row or squeeze the content into a zero-width field.
                maxWidth: stacked || !constraints.hasBoundedWidth
                    ? double.infinity
                    : constraints.maxWidth * (wrapValue ? 0.5 : 0.6),
              ),
              child: Align(
                widthFactor: 1,
                heightFactor: 1,
                alignment: AlignmentDirectional.centerEnd,
                child: action,
              ),
            ),
          ],
        );
      },
    );
  }
}
