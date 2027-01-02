import 'dart:async';

import 'package:flutter/material.dart';

import '../app/theme_session.dart';
import '../services/settings.dart';

import 'core/text_action.dart';
import 'frame.dart';
import 'logout_confirm.dart';
import 'theme.dart';
import 'reduced_motion.dart';

export '../app/theme_session.dart' show kThemeCatalog;

/// 主题选择：跟随系统不是一个 QfThemeMode，用独立枚举表达三态。
enum ThemeChoice { followSystem, light, dark }

/// 「设置」页（2.3.0 定版样图 m11）：只放有真实后端行为的行。
/// 样图中的「自动选择最快节点／断线自动重连开关／远程时自动横屏／意见反馈」
/// 在安卓端无对应功能或与既定红线冲突，未做假开关，已单独回报总线裁定。
class SettingsPage extends StatefulWidget {
  final QfPalette palette;
  final ThemeChoice themeChoice;
  final bool rememberDevice;
  final bool rememberPassword;

  /// 远程控制时屏幕常亮（2.4.5 B9，默认开；测试构造可不传）。
  final bool keepScreenOn;
  final KeepScreenPreference? screenPreference;

  /// 只在写入获确认后通知会话，不负责请求通知权限或启动服务。
  final void Function(bool value)? onToggleKeepScreenOn;

  final String currentVersion;
  final void Function(ThemeChoice choice) onThemeChoice;
  final FutureOr<void> Function(bool value) onToggleRememberDevice;
  final FutureOr<void> Function(bool value) onToggleRememberPassword;
  final VoidCallback onCheckUpdate;
  final VoidCallback onOpenTerms;

  /// 正式「退出登录」入口（追加十）：确认后走主框架手动退出收口。
  final VoidCallback onLogout;
  final bool isPro;
  final ThemeSession? appearance;

  const SettingsPage({
    super.key,
    required this.palette,
    required this.themeChoice,
    required this.rememberDevice,
    required this.rememberPassword,
    this.keepScreenOn = true,
    this.screenPreference,
    this.onToggleKeepScreenOn,
    required this.currentVersion,
    required this.onThemeChoice,
    required this.onToggleRememberDevice,
    required this.onToggleRememberPassword,
    required this.onCheckUpdate,
    required this.onOpenTerms,
    required this.onLogout,
    this.isPro = false,
    this.appearance,
  });

  @override
  State<SettingsPage> createState() => _SettingsPageState();
}

class _SettingsPageState extends State<SettingsPage> {
  late ThemeChoice _theme = widget.themeChoice;
  late bool _rememberDevice = widget.rememberDevice;
  late bool _rememberPassword = widget.rememberPassword;
  bool _savingRemember = false;

  Future<void> _setRemember(bool value, {required bool password}) async {
    if (_savingRemember) return;
    setState(() => _savingRemember = true);
    var saved = false;
    try {
      final change = password ? widget.onToggleRememberPassword : widget.onToggleRememberDevice;
      await change(value);
      saved = value;
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(
          content: Text('登录存储异常，已停用此项自动恢复。请重试。'),
        ));
      }
    }
    if (!mounted) return;
    setState(() {
      _savingRemember = false;
      if (password) {
        _rememberPassword = saved;
      } else {
        _rememberDevice = saved;
      }
    });
  }


  String get _themeLabel => switch (_theme) {
        ThemeChoice.followSystem => '跟随系统',
        ThemeChoice.light => '浅色',
        ThemeChoice.dark => '深色',
      };

  Future<void> _pickTheme() async {
    final epoch = widget.appearance?.epoch;
    final p = widget.palette;
    final choice = await showQfDialog<ThemeChoice>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: p.cardColor,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(QfScale.radiusLg)),
        title: Text('深色模式', style: TextStyle(color: p.onCard, fontSize: QfScale.fs16, fontWeight: FontWeight.w600)),
        content: SingleChildScrollView(
          child: RadioGroup<ThemeChoice>(
          groupValue: _theme,
          onChanged: (v) {
            if (v != null) Navigator.of(ctx).pop(v);
          },
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              for (final c in ThemeChoice.values)
                RadioListTile<ThemeChoice>(
                  value: c,
                  title: Text(
                    switch (c) {
                      ThemeChoice.followSystem => '跟随系统',
                      ThemeChoice.light => '浅色',
                      ThemeChoice.dark => '深色',
                    },
                    style: TextStyle(color: p.onCard, fontSize: QfScale.fs15),
                  ),
                ),
            ],
          ),
          ),
        ),
      ),
    );
    if (choice == null || !mounted || epoch != widget.appearance?.epoch) return;
    setState(() => _theme = choice);
    widget.onThemeChoice(choice);
  }

  String _localId = 'classic';
  String get _themeId => widget.appearance?.themeId ?? _localId;

  @override
  void didUpdateWidget(covariant SettingsPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.themeChoice != widget.themeChoice) _theme = widget.themeChoice;
  }

  Future<void> _pickThemeCatalog() async {
    final session = widget.appearance;
    session?.refresh();
    final epoch = session?.epoch;
    final picked = await showQfDialog<String>(
      context: context,
      builder: (ctx) {
        Widget dialog() {
          final changed = epoch != session?.epoch;
          final unlocked = session?.isPro ?? widget.isPro;
          final p = session == null ? widget.palette : QfPalette(
            resolveThemeMode(
              pref: session.modePref,
              platformBrightness: MediaQuery.platformBrightnessOf(ctx),
            ),
            catalogId: session.themeId,
          );
          return AlertDialog(
            backgroundColor: p.cardColor,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(QfScale.radiusLg),
            ),
            title: Text('主题', style: TextStyle(
              color: p.onCard,
              fontSize: QfScale.fs16,
              fontWeight: FontWeight.w600,
            )),
            content: changed || session?.identified == false
                ? Text(
                    changed ? '账号已切换，请重新打开主题。' : '等待账号信息确认后再选择主题。',
                    style: TextStyle(color: p.onCard),
                  )
                : SingleChildScrollView(
                    child: RadioGroup<String>(
                      groupValue: _themeId,
                      onChanged: (v) {
                        if (v != null) Navigator.of(ctx).pop(v);
                      },
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          for (final t in kThemeCatalog)
                            RadioListTile<String>(
                              enabled: !t.$4 || unlocked,
                              value: t.$1,
                              activeColor: p.brand,
                              title: Text(t.$2, style: TextStyle(
                                color: t.$4 && !unlocked ? p.onCardDim : p.onCard,
                                fontSize: QfScale.fs15,
                              )),
                              secondary: t.$4 && !unlocked
                                  ? Icon(Icons.lock_outline, color: p.onCardDim,
                                      semanticLabel: '需要有效 Pro')
                                  : null,
                            ),
                        ],
                      ),
                    ),
                  ),
            actions: [
              QfTextAction(
                onPressed: () => Navigator.of(ctx).pop(),
                child: Text('取消', style: TextStyle(color: p.brand)),
              ),
            ],
          );
        }
        return session == null
            ? dialog()
            : ListenableBuilder(listenable: session, builder: (_, _) => dialog());
      },
    );
    if (picked == null || !mounted || epoch != widget.appearance?.epoch) return;
    if (session != null) {
      // 再判一次身份与当前时刻，覆盖选择与弹层退场之间发生的到期/换号。
      session.select(picked, epoch: epoch!);
      return;
    }
    final entry = kThemeCatalog.firstWhere((t) => t.$1 == picked);
    if (entry.$4 && !widget.isPro) return;
    setState(() {
      _localId = picked;
      _theme = entry.$3 ? ThemeChoice.dark : ThemeChoice.light;
    });
    widget.onThemeChoice(_theme);
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.palette;
    return Scaffold(
      backgroundColor: p.pageColor,
      body: Column(
        children: [
          QfPageHeader(
            palette: p,
            title: '设置',
            onBack: () => Navigator.of(context).pop(),
          ),
          Expanded(
            // 设置页行数会随版本增长（外观、常亮、检查更新都在“关于”之前）。
            // 用 SingleChildScrollView + Column 一次性布局全部行：360×640
            // 下“用户协议与隐私说明”在首屏之下仍然参与构建与语义树，
            // 懒构建的 ListView 会把屏外行整段丢弃，finder 与读屏都拿不到。
            child: SingleChildScrollView(
              padding: EdgeInsets.fromLTRB(16, QfScale.listTopGap,
                  16, 20 + MediaQuery.of(context).padding.bottom),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                _section('远程连接与权限'),
                _group([
                  Padding(
                    padding: const EdgeInsets.all(14),
                    child: Text(
                      'QFCore 候选：只对已授权设备开放当前版本支持的能力。查看、操作与剪贴板权限分开。AI 桥接暂未开放。',
                      style: TextStyle(color: p.onCardDim, height: 1.5),
                    ),
                  ),
                ]),
                _section('通用'),
                _group([
                  _row(
                    title: '深色模式',
                    // A9 定夺：副文案按当前档动态化（跟随系统→“跟随系统深浅”、
                    // 浅色→“白底黑字”、深色→“黑底白字”）；旧写死“黑底白字”
                    // 在选“跟随系统”时仍显示，状态不符。
                    sub: switch (_theme) {
                      ThemeChoice.followSystem => '跟随系统深浅',
                      ThemeChoice.light => '白底黑字',
                      ThemeChoice.dark => '黑底白字',
                    },
                    trailing: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(_themeLabel, style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs13)),
                        Icon(Icons.chevron_right, size: 18, color: p.onCardDim),
                      ],
                    ),
                    onTap: _pickTheme,
                  ),
                  _row(
                    title: '主题',
                    sub: widget.appearance?.identified == false
                        ? '账号确认后可选择主题'
                        : '本机按账号保存 · Pro 到期回到经典黑白',
                    trailing: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          kThemeCatalog.firstWhere((t) => t.$1 == _themeId,
                              orElse: () => kThemeCatalog.first).$2,
                          style: TextStyle(color: p.onCardDim, fontSize: QfScale.fs13),
                        ),
                        Icon(Icons.chevron_right, size: 18, color: p.onCardDim),
                      ],
                    ),
                    onTap: _pickThemeCatalog,
                  ),
                  if (widget.appearance case final session?)
                    _appearanceReceipt(session),
                  _row(
                    title: '记住此设备',
                    sub: '30 天内不用再登录',
                    trailing: Switch(
                      value: _rememberDevice,
                      activeThumbColor: p.brand,
                      onChanged: _savingRemember ? null : (v) => _setRemember(v, password: false),
                    ),
                  ),
                  _row(
                    title: '记住账号密码',
                    sub: '账号密码留在登录框，掉线自动登回',
                    trailing: Switch(
                      value: _rememberPassword,
                      activeThumbColor: p.brand,
                      onChanged: _savingRemember ? null : (v) => _setRemember(v, password: true),
                    ),
                  ),
                  _screenRow(),
                ]),
                _section('软件更新'),
                _group([
                  _row(
                    title: '当前版本 ${displayVersion(widget.currentVersion)}',
                    sub: '运行中只提醒，退出重进时完成更新',
                    trailing: QfButtonTapTarget(child: OutlinedButton(
                      onPressed: widget.onCheckUpdate,
                      style: OutlinedButton.styleFrom(
                        foregroundColor: p.brand,
                        side: BorderSide(color: p.cardBorder),
                        padding: const EdgeInsets.symmetric(horizontal: 13),
                        minimumSize: const Size(0, QfScale.buttonVisualHeight),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(QfScale.radiusMd)),
                      ),
                      child: const Text('检查更新', style: TextStyle(fontSize: QfScale.fs13, fontWeight: FontWeight.w600)),
                    )),
                    last: true,
                  ),
                ]),
                _section('关于'),
                _group([
                  _row(
                    title: '用户协议与隐私说明',
                    trailing: Icon(Icons.chevron_right, size: 18, color: p.onCardDim),
                    onTap: widget.onOpenTerms,
                    last: true,
                  ),
                ]),
                _section('账号'),
                _group([
                  _row(
                    title: '退出账号',
                    sub: '清除本机保存的登录信息',
                    titleColor: p.danger,
                    trailing: Icon(Icons.chevron_right, size: 18, color: p.onCardDim),
                    onTap: () => confirmAndLogout(context,
                        palette: p, onLogout: widget.onLogout),
                    last: true,
                  ),
                ]),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _appearanceReceipt(ThemeSession session) {
    final epoch = session.epoch;
    final message = switch (session.saveStatus) {
      AppearanceSaveStatus.ready => null,
      AppearanceSaveStatus.saving => '正在保存外观…',
      AppearanceSaveStatus.temporary => '外观仅本次生效，未保存到本机。',
      AppearanceSaveStatus.failed => session.canRetry
          ? '外观未保存到本机，仅本次生效。'
          : '外观未保存到本机，请重新选择可用主题。',
    };
    if (message == null) return const SizedBox.shrink();
    final p = widget.palette;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      child: Wrap(
        spacing: 8,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Semantics(
            liveRegion: true,
            child: Text(message, style: QfType.body14(p.onCard)),
          ),
          if (session.canRetry)
            QfTextAction(
              onPressed: () => session.retrySave(epoch: epoch),
              child: Text('重试保存', style: QfType.body14(p.brand)),
            ),
        ],
      ),
    );
  }

  Widget _screenRow() {
    final preference = widget.screenPreference;
    final apply = widget.onToggleKeepScreenOn;
    Widget row() {
      final status = preference?.status ?? ScreenSaveStatus.ready;
      return MergeSemantics(
        child: Semantics(
          liveRegion: status != ScreenSaveStatus.ready,
          child: _row(
            title: '远程控制时屏幕常亮',
            sub: switch (status) {
              ScreenSaveStatus.ready => '仅在前台远程会话中保持亮屏',
              ScreenSaveStatus.saving => '正在保存常亮设置…',
              ScreenSaveStatus.failed => '常亮设置未保存，请重试',
            },
            trailing: Switch(
              value: preference?.enabled ?? widget.keepScreenOn,
              activeThumbColor: widget.palette.brand,
              onChanged: status == ScreenSaveStatus.saving || apply == null
                  ? null
                  : (value) async {
                      if (preference == null || await preference.save(value)) {
                        apply(value);
                      }
                    },
            ),
            last: true,
          ),
        ),
      );
    }

    return preference == null
        ? row()
        : ListenableBuilder(listenable: preference, builder: (_, _) => row());
  }

  Widget _section(String text) {
    // C §1.3：分区标题高 32。
    return SizedBox(
      height: 32,
      child: Align(
        alignment: Alignment.centerLeft,
        child: Padding(
          padding: const EdgeInsets.only(left: 2),
          child: Text(text, style: QfType.label11(widget.palette.textSecondary)),
        ),
      ),
    );
  }

  // A §2.6 去卡片化：设置分组不再做卡片容器，扁平列表＋行间分隔线。
  Widget _group(List<Widget> rows) {
    return Column(children: rows);
  }

  Widget _row({
    required String title,
    String? sub,
    required Widget trailing,
    VoidCallback? onTap,
    bool last = false,
    Color? titleColor,
  }) {
    final p = widget.palette;
    return InkWell(
      onTap: onTap,
      child: Container(
        constraints: const BoxConstraints(minHeight: 56),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
        decoration: BoxDecoration(
          // 6 项定夺②：行间分隔线用实色卡片边框（60% 半透明边框叠在卡片上
          // 会渲染出第 7 个灰阶）；最后一行无分隔。
          border: last ? null : Border(bottom: BorderSide(color: p.cardBorder)),
        ),
        child: LayoutBuilder(
          builder: (context, constraints) {
            final label = Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(title, style: QfType.title16(titleColor ?? p.onCard)),
                if (sub != null) ...[
                  const SizedBox(height: 2),
                  Text(sub, style: QfType.meta12(p.textSecondary)),
                ],
              ],
            );
            // 窄屏或大字体时让文字与操作区分行，避免重要说明被截断。
            if (constraints.maxWidth < 260 ||
                MediaQuery.textScalerOf(context).scale(16) > 21) {
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  label,
                  const SizedBox(height: 8),
                  Align(alignment: Alignment.centerRight, child: trailing),
                ],
              );
            }
            return Row(
              children: [Expanded(child: label), const SizedBox(width: 12), trailing],
            );
          },
        ),
      ),
    );
  }
}
