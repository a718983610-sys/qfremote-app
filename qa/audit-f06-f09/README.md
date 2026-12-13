# Windows 候选测试门与 Android 测试前置
Windows 快速开发：`node windows/test/run-all.js`。发布门：`node windows/test/run-all.js --release`。调用者另设 `QFR_WINDOWS_TEST_REPORT` 为本次 JSON 输出文件。开发门可跳过缺少系统前置的套件；发布门任何套件失败或跳过、固定的两个 Electron 套件或 release-gate-test.js 缺失，均非零。逐文件清册不代替产品实装与回滚。

发布输入：`QFR_ARTIFACT_RECEIPT` 指定独立制品目录内的绝对收据路径；`QFR_ARTIFACT_RECEIPT_SHA256` 从可信构建/验收渠道另取，不从候选自生成。示意收据结构（非真实原件）：

    {"schema":1,"commit":"<40位HEAD>","build":30000,"version":"3.0.0","files":{"exe":{"path":"outer.exe","bytes":100,"sha256":"<64 hex>"},"inner":{"path":"inner.exe","bytes":100,"sha256":"<64 hex>"},"app7z":{"path":"app.7z","bytes":100,"sha256":"<64 hex>"},"dll":{"path":"plugins/nsis7z.dll","bytes":100,"sha256":"<64 hex>"},"payloadManifest":{"path":"payload/file-manifest.txt","bytes":100,"sha256":"<64 hex>"}}}

归档与清单从收据所在目录解析；不存在、越界、摘要/字节/同提交同版本不符均拒绝。原有 release gate 仍负责检查产品和 payload 清单内容。收据完整性本身不证明独立签认，也不替代 Windows 正常权限下的跨账号、安装、卸载与回滚验收。

Android：`python3 qa/audit-f06-f09/android-preflight.py` 输出 JSON 及退出码。Flutter 3.47.8 / JDK 17 / Gradle 8.14.3 对应当前仓内截图流程，优先使用项目 wrapper；截图模拟器按 Pixel 6、API 34、google_apis/x86_64 记录；另行验真真实设备。工具探测不会连接任何设备。仅截图阶段 P2/P3 必须由目标应用持有前台，Chrome 等非目标前台或未知状态拒绝采作证据。输入 APK 摘要分开存；实际候选来源、示例环境与正式设备证据分别登记。历史首次失败不得删除。

P29 的 J01–J07 是新增契约夹具。缺原联合脚本及其断言原件时，请分别记“原套件 NOT_RUN”和“新增契约结果”，不得用七条名称证明等价。真实端的 analyze / unit / 构建 / 模拟器 / 真机仍逐项登记，不因预检成功或失败自动获得产品结论。
