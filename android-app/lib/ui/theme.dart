import 'package:flutter/material.dart';

/// QF 家族设计语言（与 Windows 壳、网页版同一套令牌，2026-10-24 现代版）：
/// 会话与壳控件采用黑白灰。枚举 blue 与已存偏好保留兼容，表示浅色模式。
enum QfThemeMode { blue, dark }

extension QfThemeModeX on QfThemeMode {
  String get prefValue => this == QfThemeMode.blue ? 'blue' : 'dark';
  static QfThemeMode fromPref(String? v) =>
      v == 'dark' ? QfThemeMode.dark : QfThemeMode.blue;
}

/// 初始主题裁决（纯函数）：用户手动选过（偏好非空）永远听用户的；
/// 从没选过时跟随系统深浅——系统深色用深灰主题，否则浅色模式。
/// 系统切换深浅时也按同一口径实时跟随（仅限没手动选过的用户）。
QfThemeMode resolveThemeMode({
  String? pref,
  required Brightness platformBrightness,
}) {
  if (pref != null && pref.isNotEmpty) return QfThemeModeX.fromPref(pref);
  return platformBrightness == Brightness.dark
      ? QfThemeMode.dark
      : QfThemeMode.blue;
}

class QfPalette {
  final QfThemeMode mode;
  const QfPalette(this.mode);

  bool get isDark => mode == QfThemeMode.dark;

  /// 品牌主色（按钮、强调）
  static const Color brand = Color(0xFF686868);

  /// 工具栏底色：平涂
  Color get toolbarColor =>
      isDark ? const Color(0xFF262626) : const Color(0xFF686868);

  /// 工具栏底部发丝线
  Color get toolbarBorder => isDark
      ? Colors.white.withValues(alpha: 0.08)
      : Colors.black.withValues(alpha: 0.18);

  /// 品牌页（启动/断线/强更）底色：与网页端中性浅灰 / 深灰
  Color get pageColor =>
      isDark ? const Color(0xFF181818) : const Color(0xFFF7F7F7);

  /// 看护状态行底色
  Color get statusLineColor =>
      isDark ? const Color(0xFF262626) : const Color(0xFF282828);

  /// 卡片：亮主题白卡 / 深色 #262626
  Color get cardColor =>
      isDark ? const Color(0xFF262626) : Colors.white;
  Color get cardBorder => isDark
      ? Colors.white.withValues(alpha: 0.07)
      : const Color(0xFF282828).withValues(alpha: 0.08);
  Color get onCard => isDark ? const Color(0xFFEFEFEF) : const Color(0xFF2C2C2C);
  Color get onCardDim =>
      isDark ? const Color(0xFFA0A0A0) : const Color(0xFF6C6C6C);

  /// 品牌标牌面：浅色底用深灰牌 #282828 承载、深色底用白牌承载
  /// （三端口径：不许白字标直接上白底）
  Color get tileFill =>
      isDark ? Colors.white : const Color(0xFF282828);
  Color get tileBorder => isDark
      ? Colors.white.withValues(alpha: 0.08)
      : const Color(0xFFE6E6E6);

  Color get toolbarIcon => Colors.white;

  /// 卡片阴影：令牌口径平涂无阴影，恒为空（保留 getter 免改调用点）
  List<BoxShadow> get cardShadow => const [];

  /// 中性强调（更新徽标、进度）；状态语义颜色保留
  static const Color accent = Color(0xFF9B9B9B);
  static const Color probeOk = Color(0xFF1DB954);
  static const Color probeBad = Color(0xFFE5484D);
  static const Color probeBusy = Color(0xFFF5A623);

  /// 兼容令牌名：中性深灰/发丝/正文/次要。
  static const Color navy = Color(0xFF282828);
  static const Color hairline = Color(0xFFE6E6E6);
  static const Color textMain = Color(0xFF2C2C2C);
  static const Color textDim = Color(0xFF6C6C6C);

  /// 列表行浅灰图标片底色（深色模式用卡片内浅一档）。
  Color get iconChipColor =>
      isDark ? const Color(0xFF303030) : const Color(0xFFF3F3F3);
}

/// 三端统一标度（排版批1 P30 地基，与网页 app.css :root 同一套数）：
/// 字阶 11/12/13/14/15/16/20/24/29、间距 4/8/12/16/20/24/32/48/64、
/// 圆角 8/14/999、内容封顶 1184（阅读类）/560（弹窗卡类）。
/// 本批先落常量，新代码一律引用；存量硬编码逐页归一在大版本轮继续。
class QfScale {
  static const double fs11 = 11, fs12 = 12, fs13 = 13, fs14 = 14, fs15 = 15,
      fs16 = 16, fs20 = 20, fs24 = 24, fs29 = 29;
  static const double sp1 = 4, sp2 = 8, sp3 = 12, sp4 = 16, sp5 = 20,
      sp6 = 24, sp7 = 32, sp9 = 48, sp10 = 64;
  static const double rSmall = 8, rCard = 14, rPill = 999;
  static const double maxReadWidth = 1184, maxCardWidth = 560;
  static const double minTouch = 48;
}

/// 品牌默认头像占位（全产品统一）：深灰圆盘＋白色断环＋灰点。
/// 没有真实头像时一律用它，不许用系统默认人像或灰色剪影。
class QfAvatarPlaceholder extends StatelessWidget {
  final double size;
  const QfAvatarPlaceholder({super.key, this.size = 40});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: const BoxDecoration(color: QfPalette.navy, shape: BoxShape.circle),
      child: CustomPaint(painter: _AvatarMarkPainter(), size: Size(size, size)),
    );
  }
}

class _AvatarMarkPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final c = Offset(size.width / 2, size.height / 2);
    final r = size.width * 0.30;
    final ring = Paint()
      ..color = Colors.white
      ..style = PaintingStyle.stroke
      ..strokeWidth = size.width * 0.075
      ..strokeCap = StrokeCap.round;
    // 断环：留出右上缺口放灰点（与品牌标志同一画法）。
    canvas.drawArc(
      Rect.fromCircle(center: c, radius: r),
      0.9,
      5.1,
      false,
      ring,
    );
    final dot = Paint()..color = QfPalette.accent;
    canvas.drawCircle(
      Offset(c.dx + r * 0.78, c.dy - r * 0.78),
      size.width * 0.085,
      dot,
    );
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

/// 列表行（全产品统一）：浅灰图标片＋标题＋右箭头，整行可点，行高不小于 48。
class QfListRow extends StatelessWidget {
  final QfPalette palette;
  final IconData icon;
  final String title;
  final String? subtitle;
  final VoidCallback? onTap;

  const QfListRow({
    super.key,
    required this.palette,
    required this.icon,
    required this.title,
    this.subtitle,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final p = palette;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(14),
      child: Container(
        constraints: const BoxConstraints(minHeight: 48),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        child: Row(
          children: [
            Container(
              width: 36,
              height: 36,
              decoration: BoxDecoration(
                color: p.iconChipColor,
                borderRadius: BorderRadius.circular(10),
              ),
              child: Icon(icon, size: 20, color: p.isDark ? p.onCardDim : QfPalette.brand),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(title,
                      style: TextStyle(
                          color: p.onCard, fontSize: 15, fontWeight: FontWeight.w600)),
                  if (subtitle != null) ...[
                    const SizedBox(height: 2),
                    Text(subtitle!,
                        style: TextStyle(color: p.onCardDim, fontSize: 12.5)),
                  ],
                ],
              ),
            ),
            Icon(Icons.chevron_right, size: 20, color: p.onCardDim),
          ],
        ),
      ),
    );
  }
}
