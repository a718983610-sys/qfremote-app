# 第三轮全端并行辅助（2026-12-13）
基线 `7bf3c26a2f7a3445ee1c8007ee21b1d9600b692f`，独立候选；不覆盖老蒋本地工作。
| 方向 | 本次落点 | 需执行的验收 |
|---|---|---|
| Windows | loading.html：极窄进度条不固定撑宽，8 秒慢提示不再误称当前可复制日志 | 8s/15s 状态、短窗口、DPI、深浅主题 |
| Android | compact_layout_regression_test.dart：权益抽屉关闭控件实际 MediaQuery 1.3 倍，旋转前后都断言 | flutter test test/ui/compact_layout_regression_test.dart |
| Apple | AssistantDemoPanel：编辑输入时清除旧模板回复、长回复保留纵向高度 | Xcode + iPhone/iPad 大字、编辑、撤销本机演示授权；仍只是演示，不接网络 |
| Web | shell-layout.spec.mjs：短视口长弹窗可滚至操作、点击后关闭 | npx playwright test shell-layout.spec.mjs |
| 官网 | check-site-shot-render.py：新增 320x568、667x320 两个视口，计数随矩阵变化 | 在离线浏览器中跑脚本；不替换候选图、不将其当正式实拍 |
当前仅提交与静态核对，不宣称任何新增运行测试通过。#4、#5、#6 仍为待验收独立候选；与其已知路径不重叠。父线按最新树择取。本轮不修改会员合同、品牌资产、正式发布门禁，不合 main、不部署、不签名。
