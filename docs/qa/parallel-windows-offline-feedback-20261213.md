# Windows 断线页反馈与窄窗口辅助
基线 7bf3c26a2f7a3445ee1c8007ee21b1d9600b692f。offline.html 在老蒋 e03d978、PR8/9/10 对照中 blob 一致。修复复制日志重复操作造成旧反馈计时器覆盖新状态、复制失败未独立播报的问题；保留既有日志内容和重试逻辑。窄窗口按钮纵排及焦点滚动间距。新增隔离 jsdom 回归：不连接服务器、不触实际剪贴板、不运行 Electron。待在 windows/ 执行 node test/offline-copy-feedback-test.js，再做真机 DPI/短窗口及辅助功能验收。未运行 Node/jsdom 或真机，不修改发布门禁、品牌与会员合同。
