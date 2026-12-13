# 并行辅助：Android 关于页更新操作布局与失败恢复
范围：S31-23 全页面排版及适配。基线 7bf3c26a2f7a3445ee1c8007ee21b1d9600b692f。已对比老蒋 e03d978、PR8 50e949d，两个源文件 blob 与基线一致。
- about.dart：按弹窗内容实际宽度与字号选择更新按钮横排/纵排；不修改下载、签名、安装和强更政策。捕获检查回调异常，显示现有四态失败文案并恢复检查按钮。
- about_update_check_test.dart：添加异常后重试成功、320×640 双倍字号真实弹窗内断言、纵排位置和按钮可达的测试。
- 待执行 flutter test test/about_update_check_test.dart test/dialog_census_test.dart test/ui/compact_layout_regression_test.dart，另需真机横竖屏、系统大字号。当前未执行 Flutter，不视为通过或发版许可。
- 由父线对最新集成树择取；不修改 main/生产/发版门禁。
