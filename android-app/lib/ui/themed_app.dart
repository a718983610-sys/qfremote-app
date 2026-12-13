import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'theme.dart';

/// 只传渲染所需的已解析外观，不传账号、凭据或权益副本。
typedef QfThemeSelection = ({QfThemeMode mode, String catalogId});

class QfThemedApp extends StatelessWidget {
  const QfThemedApp({super.key, required this.selection, required this.home});

  final ValueListenable<QfThemeSelection> selection;
  final Widget home;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<QfThemeSelection>(
      valueListenable: selection,
      child: home,
      builder: (context, choice, home) {
        final isDark = choice.mode == QfThemeMode.dark;
        final systemIcons = isDark ? Brightness.light : Brightness.dark;
        SystemChrome.setSystemUIOverlayStyle(
          SystemUiOverlayStyle(
            statusBarColor: Colors.transparent,
            statusBarIconBrightness: systemIcons,
            statusBarBrightness: isDark ? Brightness.dark : Brightness.light,
            systemNavigationBarColor: Colors.transparent,
            systemNavigationBarIconBrightness: systemIcons,
          ),
        );
        return MaterialApp(
          title: 'QFRemote',
          debugShowCheckedModeBanner: false,
          // 退出、到期或换号时不保留上一账号的颜色渐变；非活动档也不存目录。
          themeAnimationStyle: AnimationStyle.noAnimation,
          theme: QfTheme.light(catalogId: isDark ? 'classic' : choice.catalogId),
          darkTheme: QfTheme.dark(catalogId: isDark ? choice.catalogId : 'classic'),
          themeMode: isDark ? ThemeMode.dark : ThemeMode.light,
          home: home,
        );
      },
    );
  }
}
