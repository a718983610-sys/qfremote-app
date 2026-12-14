# Android 共用操作行布局补强
基线 7bf3c26a2f7a3445ee1c8007ee21b1d9600b692f；与老蒋 e03d978、PR8 50e949d、PR9 cc0b9f3 的 action_row.dart blob 一致。
S31-23：横向 Flex 的非弹性 action 可能获得无界宽度，长文字会挤占正文。常规操作最大占可用宽度 60%，原 wrapValue 50% 保留；纵排条件及同一 Flex 子树保留，不压缩字号。百分比是本轮布局候选，不是站长新增产品规则。
新测试使用合成文本和本机输入框：360dp 行宽、普通/双倍字号、长按钮、输入焦点、草稿、点击和 wrapValue 模式。不接网络、不执行业务操作。
待 Flutter 运行：flutter test test/ui/action_row_width_test.dart test/ui/compact_layout_regression_test.dart；以及复用页面真机大字号、旋转、窄屏。未执行 Flutter/真机，不代表通过。
不改变业务、品牌或发版门禁；由父线核最新树后择取。
