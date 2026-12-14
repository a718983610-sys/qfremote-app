import 'package:flutter/material.dart';

import '../core/license.dart';
import 'core/action_row.dart';
import 'qf_icons.dart';
import 'theme.dart';

/// 许可拦截面（2.3.1 阶段 D；设计稿 §四 + 契约 §7.5.5）：
/// 四要素齐全——当前账号、状态名称（标题）、产生原因（正文）、下一步操作
/// （主按钮）；G 类主按钮＝前往购买、B 类主按钮＝提交申诉，两类不共用文案；
/// G1/G2/G5 附转赠领取指引（L16）＋激活领取区（L17 输入框＋「领取密钥」）；
/// 申诉入口在全部封禁态可达；客服咨询入口常设。
class LicenseGatePage extends StatefulWidget {
  final QfPalette palette;
  final String username;
  final GateCopy copy;
  final Future<LicenseOpResult?> Function(String key)? onClaim;
  final VoidCallback onPurchase;
  final VoidCallback onAppeal;
  final VoidCallback onSupport;
  final VoidCallback onLogout;
  final VoidCallback onRecheck;

  /// 拦截码（F-A8 返工，C §1.3）：LicenseDecision.code，由 main 传入；
  /// 为空时不显示 chip（旧调用点／测试不传时不破版）。
  final String? decisionCode;

  /// G3 时的「申诉换绑设备」入口（§11.9）；为 null 时不显示。
  final VoidCallback? onRebind;

  const LicenseGatePage({
    super.key,
    required this.palette,
    required this.username,
    required this.copy,
    this.decisionCode,
    required this.onClaim,
    required this.onPurchase,
    required this.onAppeal,
    required this.onSupport,
    required this.onLogout,
    required this.onRecheck,
    this.onRebind,
  });

  @override
  State<LicenseGatePage> createState() => _LicenseGatePageState();
}

class _LicenseGatePageState extends State<LicenseGatePage> {
  final _claimCtrl = TextEditingController();
  Object? _attempt;
  bool get _claimBusy => _attempt != null;
  String? _claimOut;
  Key _pageKey = UniqueKey();

  @override
  void didUpdateWidget(LicenseGatePage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.username == widget.username &&
        oldWidget.decisionCode == widget.decisionCode &&
        oldWidget.copy.title == widget.copy.title &&
        oldWidget.copy.body == widget.copy.body &&
        oldWidget.copy.hasClaimBox == widget.copy.hasClaimBox &&
        (oldWidget.onClaim == null) == (widget.onClaim == null)) {
      return;
    }
    // 同路由换账号、裁决或移除入口：清掉旧输入和回执，滚回新的状态标题。
    // 只换主题或文字大小不重置，也不以闭包身份判断是否已换账号。
    _attempt = null;
    _claimCtrl.clear();
    _claimOut = null;
    _pageKey = UniqueKey();
  }

  @override
  void dispose() {
    _claimCtrl.dispose();
    super.dispose();
  }

  Future<void> _submitClaim() async {
    final onClaim = widget.onClaim;
    if (onClaim == null || _claimBusy) return;
    final input = _claimCtrl.text;
    // 格式分支本地先判（L17(d)）：格式不正确不打服务端、不计任何风控
    if (!isKeyFormatValid(input)) {
      setState(() => _claimOut = claimDisplayText(input: input, result: null));
      return;
    }
    final attempt = Object();
    setState(() {
      _attempt = attempt;
      _claimOut = null;
    });
    LicenseOpResult? result;
    try {
      // 给既有各段网络等待留足时间。这里只限界面等待，不取消业务也不重发。
      result = await onClaim(input.trim()).timeout(const Duration(seconds: 30));
    } catch (_) {
      // 不把平台异常或请求细节当作用户回执。
    }
    if (!mounted || !identical(_attempt, attempt)) return;
    setState(() {
      _attempt = null;
      _claimOut = result == null
          ? '领取结果暂未确认，请先重新检查状态。'
          : claimDisplayText(input: input, result: result);
    });
    if (result != null && result.ok) {
      if (_claimCtrl.text == input) _claimCtrl.clear();
      // 回执仅说明领取成功，仍由主框架重新核实许可。
      widget.onRecheck();
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.palette;
    final copy = widget.copy;
    // 只突出既有状态名称，核实中的设备仍用原文，不推断已封禁或新增入口。
    final alert = switch (widget.decisionCode) {
      'BAN_PERM' || 'BAN_UNTIL' || 'DEVICE_BANNED' || 'DEVICE_REVIEW' => true,
      _ => false,
    };
    final title = Text(
      copy.title,
      textAlign: TextAlign.center,
      style: TextStyle(
        color: alert ? p.danger : p.onCard,
        fontSize: QfScale.fs24,
        fontWeight: FontWeight.w600,
      ),
    );
    return Scaffold(
      backgroundColor: p.pageColor,
      body: SafeArea(
        child: ListView(
          key: _pageKey,
          padding: const EdgeInsets.fromLTRB(16, 28, 16, 24),
          children: [
            const Center(child: QfAvatarPlaceholder(size: 54)),
            const SizedBox(height: 14),
            Center(
              child: Semantics(
                container: true,
                header: true,
                liveRegion: alert,
                child: alert
                    ? Container(
                        decoration: BoxDecoration(
                          color: p.cardColor,
                          borderRadius: BorderRadius.circular(QfScale.radiusMd),
                          border: Border.all(color: p.danger),
                        ),
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                        child: title,
                      )
                    : title,
              ),
            ),
            const SizedBox(height: 6),
            Center(
              child: Text(
                  // C2-09（发版前全量审，DS flash 裁定）：设备级门禁先于账号信息
                  // 落地且无保存凭据时 username 为空——原样渲染会显示空白账号，
                  // 改示占位说明，不把空值当真实账号呈现。
                  widget.username.trim().isEmpty
                      ? '当前账号：暂未读取到（请以控制台登录账号为准）'
                      : '当前账号：${widget.username}',
                  style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs13)),
            ),
            const SizedBox(height: 16),
            // F-A8：拦截码 chip（decision.code 原样显示，不编新码）；
            // 为空时整行不出现。
            if (widget.decisionCode != null)
              Center(
                child: QfStatusChip(
                  palette: p,
                  label: widget.decisionCode!,
                  dotColor: p.danger,
                ),
              ),
            if (widget.decisionCode != null) const SizedBox(height: 16),
            Container(
              decoration: BoxDecoration(
                color: p.cardColor,
                borderRadius: BorderRadius.circular(QfScale.radiusMd),
                border: Border.all(color: p.cardBorder),
              ),
              padding: const EdgeInsets.fromLTRB(16, 15, 16, 15),
              child: Text(copy.body,
                  // A §2.2：正文 14/22/400；拦截码 decision.code 未传入
                  // 本页（见缺数据清单），不编 G-code chip。
                  style: QfType.body14(p.onCard)),
            ),
            if (copy.hasTransferGuide) ...[
              const SizedBox(height: 12),
              Text(kTransferGuideText,
                  style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs13, height: 1.6)),
            ],
            if (copy.hasClaimBox && widget.onClaim != null) ...[
              const SizedBox(height: 16),
              Container(
                decoration: BoxDecoration(
                  color: p.cardColor,
                  borderRadius: BorderRadius.circular(QfScale.radiusMd),
                  border: Border.all(color: p.cardBorder),
                ),
                padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(kClaimInputLabel,
                        style: TextStyle(
                            color: p.onCard, fontSize: QfScale.fs14, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 10),
                    QfTextFieldTapTarget(builder: (node) => TextField(
                      focusNode: node,
                      controller: _claimCtrl,
                      readOnly: _claimBusy,
                      onChanged: (_) {
                        if (_claimOut != null) setState(() => _claimOut = null);
                      },
                      maxLength: 40,
                      autocorrect: false,
                      enableSuggestions: false,
                      textCapitalization: TextCapitalization.characters,
                      decoration: InputDecoration(
                        hintText: '粘贴完整密钥串',
                        counterText: '',
                        border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(QfScale.radiusMd)),
                        contentPadding: const EdgeInsets.symmetric(
                            horizontal: 12, vertical: 8),
                      ),
                    )),
                    const SizedBox(height: 10),
                    SizedBox(
                      width: double.infinity,
                      child: QfButtonTapTarget(child: FilledButton(
                        onPressed: _claimBusy ? null : _submitClaim,
                        style: FilledButton.styleFrom(
                          backgroundColor: p.brand,
                          minimumSize: const Size(0, QfScale.buttonVisualHeight),
                          shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(QfScale.radiusMd)),
                        ),
                        child: Text(_claimBusy ? '正在领取…' : '领取密钥',
                            style: const TextStyle(
                                fontSize: QfScale.fs15, fontWeight: FontWeight.w600)),
                      )),
                    ),
                    if (_claimOut != null) ...[
                      const SizedBox(height: 10),
                      Semantics(
                        liveRegion: true,
                        child: Text(_claimOut!,
                            style: TextStyle(
                                color: p.onCard, fontSize: QfScale.fs14, height: 1.55)),
                      ),
                    ],
                  ],
                ),
              ),
            ],
            const SizedBox(height: 18),
            if (copy.primary == GatePrimary.purchase)
              QfButtonTapTarget(child: FilledButton(
                onPressed: widget.onPurchase,
                style: FilledButton.styleFrom(
                  backgroundColor: p.brand,
                  minimumSize: const Size(0, QfScale.buttonVisualHeight),
                  shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(QfScale.radiusMd)),
                ),
                child: const Text('前往购买',
                    style: TextStyle(fontSize: QfScale.fs16, fontWeight: FontWeight.w600)),
              )),
            if (copy.primary == GatePrimary.appeal)
              QfButtonTapTarget(child: FilledButton(
                onPressed: widget.onAppeal,
                style: FilledButton.styleFrom(
                  backgroundColor: p.brand,
                  minimumSize: const Size(0, QfScale.buttonVisualHeight),
                  shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(QfScale.radiusMd)),
                ),
                child: const Text('提交申诉',
                    style: TextStyle(fontSize: QfScale.fs16, fontWeight: FontWeight.w600)),
              )),
            if (copy.hasRebind && widget.onRebind != null)
              QfButtonTapTarget(child: TextButton(
                onPressed: widget.onRebind,
                child: const Text('申诉换绑设备'),
              )),
            const SizedBox(height: 6),
            QfButtonTapTarget(child: TextButton(
              onPressed: widget.onRecheck,
              child: const Text('重新检查状态'),
            )),
            Wrap(
              alignment: WrapAlignment.center,
              children: [
                QfButtonTapTarget(child: TextButton(
                  onPressed: widget.onSupport,
                  child: const Text('咨询智能客服'),
                )),
                QfButtonTapTarget(child: TextButton(
                  onPressed: widget.onLogout,
                  child: Text('退出账号',
                      style: TextStyle(color: p.danger)),
                )),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// 试用提示条（TrialBar，与网页正本同条件同文案；出现在「我的」页顶部）。
class TrialBar extends StatelessWidget {
  final QfPalette palette;
  final String text;
  final VoidCallback onPurchase;

  const TrialBar({
    super.key,
    required this.palette,
    required this.text,
    required this.onPurchase,
  });

  @override
  Widget build(BuildContext context) {
    final p = palette;
    return Container(
      decoration: BoxDecoration(
        color: p.cardColor,
        borderRadius: BorderRadius.circular(QfScale.radiusMd),
        border: Border.all(color: p.cardBorder),
      ),
      padding: const EdgeInsets.fromLTRB(16, 13, 16, 13),
      child: QfActionRow(
        content: Row(
          children: [
            QfIcon(QfIconKind.clock, size: 20, color: p.brand),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(text,
                      style: TextStyle(
                          color: p.onCard, fontSize: QfScale.fs15, fontWeight: FontWeight.w600)),
                  const SizedBox(height: 3),
                  Text('试用结束后，电脑与手机需使用激活密钥继续使用；购买密钥后，网页版免费开通，可在任意设备登录使用。',
                      style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs13, height: 1.45)),
                ],
              ),
            ),
          ],
        ),
        action: QfButtonTapTarget(child: FilledButton(
          onPressed: onPurchase,
          style: FilledButton.styleFrom(
            backgroundColor: p.brand,
            minimumSize: const Size(0, QfScale.buttonVisualHeight),
            padding: const EdgeInsets.symmetric(horizontal: 14),
            shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(QfScale.rPill)),
          ),
          child: const Text('购买密钥', style: TextStyle(fontWeight: FontWeight.w600)),
        )),
      ),
    );
  }
}
