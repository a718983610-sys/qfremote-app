# Apple 候选版本与历史预览
唯一来源是仓库根 version.json；MARKETING_VERSION 原样镜像 version，Apple build 从整数 n 分解为 floor(n/10000).floor(n/100)%100.n%100（三组整数，后两组各取两位后去前导零）。例如 30000 → 3.0.0，30001 → 3.0.1，30100 → 3.1.0。本方案支持 10000 至 99999999，不允许溢出或静默截断；同一市场版本内每个不同发行构建仍须递增。参考 [Apple CFBundleVersion](https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleversion)。这一保守编码兼容传统四位/两位/两位限制。

更新正本时，同时更新 Xcode app target 的 Debug 和 Release 两处镜像。仓库根运行：
- python3 AppleApp/Distribution/check_apple_version.py（仅源码检查，不代替构建）
- python3 AppleApp/Distribution/test_apple_version.py（独立临时目录、合成 plist 和模拟归档，无签名或设备操作）
- 在对应源码提交下运行既有 measure_unsigned_ipa.py：登记实际候选字节前必须匹配同版本和 build；仍需外部验真来源、提交和签名。

VerifiedPreview/ 是只读历史快照：旧 build 1 保持原数字，不随当前候选重贴标签，不是下载许可。当前新构建、有效签名、iPhone/iPad 实装及续签均须分别取得同批证据；不得把源码校验、模拟归档或旧包当作其回执。

隔离 iPhone／iPad 无签候选构建将 `QFR_SOURCE_REVISION` 写入归档的 Info.plist；
`measure_unsigned_ipa.py --verify-checkout` 只在指定完整提交、工具所处的 HEAD
与归档内标记一致时记录这项证据。它只证明字段与本地提交一致，不代替构建
来源证明、签名、AltStore 安装或 iPhone／iPad 真机回执。没有开启此检查的
旧调用仅有提交标签（`SOURCE_LABEL_ONLY`）。

隔离产品候选（`--require-product-session-v1`）先对同一份 IPA 字节完成单一 iPhoneOS
应用结构及已知旧账号／传输标记检查，通过后才写测量回执。回执
`legacyArchiveEvidence` 只表示该次扫描未命中已知标记，不表示已签名、已安装、
真实会话可用或全仓已清理。通用的历史测量入口不增加该字段。
