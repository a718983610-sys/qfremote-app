import 'package:flutter/material.dart';

import '../data/session/reconnect_wiring.dart';
import 'theme.dart';

/// RC-04：保留原有遮挡。取消期间不提前放行，也不让旧按钮取消新会话。
class ReconnectOverlay extends StatelessWidget {
  const ReconnectOverlay({
    super.key,
    required this.palette,
    required this.session,
  });

  final QfPalette palette;
  final ReconnectSession session;

  @override
  Widget build(BuildContext context) {
    // 不让读屏访问被遮住的按钮。先停在中立焦点，不把刚按下的回车
    // 当成「取消」；Tab 才进入取消按钮。上层对话框仍拥有自己的焦点。
    final current = ModalRoute.isCurrentOf(context) ?? true;
    return BlockSemantics(
      child: FocusScope(
        // 弹窗返回时重新建立中立焦点，不能沿用旧的自动聚焦记录。
        key: ValueKey(current),
        canRequestFocus: current,
        child: Focus(
          autofocus: current,
          skipTraversal: true,
          includeSemantics: false,
          child: _card(),
        ),
      ),
    );
  }

  Widget _card() {
    final cancelling = session.isCancelling;
    return Container(
      color: Colors.black54,
      child: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            primary: false,
            child: Container(
              margin: const EdgeInsets.symmetric(horizontal: 28),
              padding: const EdgeInsets.fromLTRB(26, 30, 26, 26),
              decoration: BoxDecoration(
                color: palette.cardColor,
                borderRadius: BorderRadius.circular(QfScale.radiusMd),
                border: Border.all(color: palette.cardBorder),
                boxShadow: palette.cardShadow,
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Semantics(
                    liveRegion: true,
                    child: Text(
                      session.statusText,
                      style: QfType.title16(palette.onCard),
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    cancelling ? '正在等待本次请求结束，不会再次重试。' : '重连期间不接收任何操作，恢复后自动继续。',
                  ),
                  const SizedBox(height: 18),
                  QfButtonTapTarget(
                    child: FilledButton(
                      onPressed: cancelling ? null : session.cancel,
                      child: const Text('取消重连'),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
