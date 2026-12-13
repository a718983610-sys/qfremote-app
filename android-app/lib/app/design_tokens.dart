// Stable app aliases. All canonical values are generated from tokens.json.
import '../ui/generated_tokens.dart';

abstract final class QfSpacing {
  static const double xs = QfDesignTokens.sp1;
  static const double sm = QfDesignTokens.sp2;
  static const double md = QfDesignTokens.sp3;
  static const double lg = QfDesignTokens.sp4;
  static const double xl = QfDesignTokens.sp6;
  static const double xxl = QfDesignTokens.sp7;
}

abstract final class QfRadius {
  static const double sm = QfDesignTokens.coreRadiusSm;
  static const double md = QfDesignTokens.coreRadiusMd;
  static const double lg = QfDesignTokens.coreRadiusLg;
  static const double xl = QfDesignTokens.coreRadiusXl;
  static const double pill = QfDesignTokens.rPill;
}

abstract final class QfDuration {
  static const Duration fast = Duration(milliseconds: QfDesignTokens.coreDurationFastMs);
  static const Duration normal = Duration(milliseconds: QfDesignTokens.coreDurationNormalMs);
  static const Duration slow = Duration(milliseconds: QfDesignTokens.coreDurationSlowMs);
}

/// 字号档（跟随系统字号缩放，业务代码只取档位，不写具体数字）。
abstract final class QfTextSize {
  static const double caption = QfDesignTokens.fs12;
  static const double body = QfDesignTokens.fs14;
  static const double bodyLarge = QfDesignTokens.fs16;
  static const double title = QfDesignTokens.fs18;
  static const double headline = QfDesignTokens.fs22;
}

/// 自适应断点（A-08 同源数值，见 ui/core/adaptive.dart）。
abstract final class QfBreakpoint {
  /// <600：手机单栏（底部 NavigationBar）。
  static const double compactMax = QfDesignTokens.compactMax;

  /// 600–840：平板单栏＋Rail。
  static const double mediumMax = QfDesignTokens.mediumMax;

  /// >840：桌面/大平板双栏（列表＋详情同屏）。
  static const double expandedMin = QfDesignTokens.mediumMax;
}
