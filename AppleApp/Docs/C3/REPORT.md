# APPLE C3｜IPA 打包与 AltStore 准备 · 完整实施报告

登记号：QFR-300-APPLE-C3-IPA-PACKAGING-20261211-001｜2026-12-11
本轮只做无签名 IPA 打包、验证和安装规程；本报告不是苹果端完成、真机验收或发布批准。

## 一、结构与基底

实收 `laojiang-apple-c3-ipa-packaging-20261211.zip`，3,549,901 B，SHA-256 `b7b2dff3450f61325835e991d8d763f926ba4aeffb1cd474d67be9739e30f7fc`。17 个成员 CRC 全过、根登记 15/15 的字节及 SHA 对齐。云电脑从指定远端读取 `ci/apple-iphone-scaffold @ fa4e60a10ddb32ce42ff2b9b010768b1f48368f2`，HEAD 与任务书一致。只在 `ci/apple-ipa-packaging` 实施；基底和三端代码不动。Astra 分别做结构检查与文档验证；主线负责 CI、产物实测与交付。

## 二、打包工作流与 CI 原始记录

新增 `.github/workflows/apple-ipa-packaging.yml`：限制专用分支的打包相关 push，历史 P0/P8 的综合工作流保持原样。固定 macos-15、Xcode 16.4；单独 archive（Release、generic iOS、禁签名）→ Payload/单个 App → IPA → SHA/实际 plist 元数据 → 验结构 → 上传 IPA 与机器证据（保留 30 天）；单独原始日志 artifact 即使失败也尽量保存。

保留 `workflow_dispatch` 和版本／构建号输入，空值沿用 plist 对应 Xcode 变量；传值只接受数字段与点，由打包后实物对请求再核。**当前手动派发未验证**：默认分支未放新 YAML，GitHub 要求默认分支包含该工作流才能接手动派发（[GitHub Actions 官方说明](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)）。本包不碰默认分支，实际验证用专用分支 push，不将声明等于可点击。

**Mac 打包 CI：SUCCESS。** [Run 48778573699](https://github.com/a718983610-sys/qfremote-app/actions/runs/48778573699)，作业 149960712706；实际构建提交 `e8540dcb7aa95e3340c98b4ed0f5189d9aa263f5`，push 事件。macos-15，Xcode 16.4 (16F6)，Swift 6.1.2；archive、打包、结构核查、artifact 上传及原始日志上传成功。交付 ZIP 内 `evidence/ci/` 保留原始四件，不以本报告替代日志。精确摘录：

```text
commit=e8540dcb7aa95e3340c98b4ed0f5189d9aa263f5 event=push
Xcode 16.4
Build version 16F6
CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO
** ARCHIVE SUCCEEDED **
07d78323e41196f1034704fe553c0f1f49bc2069209fc0181a5a48a7c37236dd  QFRemoteApple-unsigned.ipa
```

候选 [GitHub artifact 16518379094](https://github.com/a718983610-sys/qfremote-app/actions/runs/48778573699/artifacts/16518379094) 和 [原始日志 artifact 16518149316](https://github.com/a718983610-sys/qfremote-app/actions/runs/48778573699/artifacts/16518149316) 均已取回且 CRC 通过，外层 SHA 与 GitHub digest 一致。30 天保存，约 2027-01-10 12:03 UTC 到期；访问按 GitHub 权限，不是官网链接或可订阅源。

## 三、新 IPA 与 P9 产物比对

| 项 | P9 实收 11 | C3 新实物 |
|---|---|---|
| 对应构建源码提交 | `63740b8c8eac349acabbf4462a4d8b7c4d82d08b` | `e8540dcb7aa95e3340c98b4ed0f5189d9aa263f5` |
| 字节数 | 3,508,241 | 3,508,241 |
| 整包 SHA-256 | `e9ef2b046b1252c9715e75af063cf3919c375409d8d1fa4438ddae4ea5a28466` | `07d78323e41196f1034704fe553c0f1f49bc2069209fc0181a5a48a7c37236dd` |
| Bundle ID / 版本 / 构建 | top.qfremote.apple.p0 / 3.0.0 / 1 | 同上 |
| 最低系统与设备族 | 16.0 / iPhone、iPad | 同上 |
| Info.plist SHA-256 | `f48adffddc76a2aeed193010130c18fed616e1541801291ccbfec1a36dcc292c` | 同上 |

不同整包 SHA 不得称逐字节可重复。独立比较两 ZIP 的 8 成员：成员集合相同，每一成员解压后的 SHA 相同（原生主程序、图标、Assets.car、Info.plist 和 PkgInfo 都未改变），Mach-O UUID 都是 `90dda919e4c33902a092af9b9da47524`，plist 字段 0 差异。进一步对全文件字节定位，96 个差异字节全部属于 ZIP 的时间戳：32 个在 DOS 时间日期字段、64 个在 Info-ZIP 扩展 0x5855 时间字段，范围外差异 0。未重编码、未改任一 IPA。故可确认 App 载荷逐成员复现；不可宣称 IPA 外层字节级可重复。细节 `evidence/p9-vs-c3.json`。P8 历史 3,508,040 B / 8c543bdb… 只是登记，不参与此次对账。

## 四、AltStore 结构核查

C3 新产物在 Mac 和本地复验均 **17/17 PASS**，两个结果 JSON 逐字节相等；记录包括：

| 核查项 | 实测 |
|---|---|
| SHA/大小/CRC/条目唯一 | SHA、3,508,241 B 与 CI 元数据逐项相符，8 个唯一条目，CRC PASS |
| 应用结构 | 唯一 Payload/QFRemoteApple.app，Info.plist、QFRemoteApple 主程序在位 |
| 目标与字段 | iPhoneOS/APPL、Bundle ID top.qfremote.apple.p0，3.0.0 / 1 / 16.0 / 设备族 [1,2] 与元数据一致 |
| 无签名结构 | 无 embedded.mobileprovision、无 _CodeSignature；ARM64 主程序的 56 个装载命令无 LC_CODE_SIGNATURE（包括 ad hoc） |
| 签名与真实安装 | NOT_RUN；没有 Apple 账号、真机、证书或 AltStore 签名验证 |

P9 实物也独立通过作对照，8 个临时反例均退出 1（版本/大小/SHA 不符、两个 App、配置文件、签名目录、主程序签名标记及 CRC 损坏）。这是结构检测，不是安装、真机识别或对任意嵌套二进制签名鉴证。

## 五、AltStore 源模板与指引

`AppleApp/Distribution/altstore-source.template.json` 有 apps 数组与 8 个指定字段；下载地址始终为空，不将私有、短期 CI 链接嵌作公开源。仅以本轮新候选的实物元数据回填可核字段；构建时间戳只作模板候选证据，不是公开发布日期。模板不可作为正式订阅源。更新 `AppleApp/Docs/ALTSTORE-CLASSIC.md`，七天续签、设备信任、到期后处理及会员计时边界均分开；没有凭据或证书。

## 六、真机规程

`AppleApp/Docs/ALTSTORE-DEVICE-PROTOCOL.md` 列前置、每步操作者及截图、时间、结果和失败登记。只交规程：父线先验实际 IPA，站长本人使用获准设备及自己的账户进行安装、签名与续签；本轮全程 NOT_RUN。更新 `AppleApp/Docs/DESIGN-MAP.md` 确认全 26 章，C3 实现只记打包/分发准备，未实现与未验不升级。原 P9 两份验收表未动。

## 七、已知状态（不改判）

- iPhone 17 Pro 模拟器旧回执启动成功；iPad Pro (M5) 两次 simctl launch 超时（150 秒）。C3 不跑模拟器，原因和结果没有变化，不能由 archive 判 iPad 已修好。
- 苹果分支 P47 原代码两项 Metal 测试仍为历史 FAIL；另支 D01（32945d8）没有合入本分支，未触碰任何 P47 文件、断言或阈值。
- P9 38 项 8 PASS／1 FAIL／29 NOT_RUN；第 22 章正式 28 子项题干未实收、均 NOT_RUN。真实账号、远控、真机、签名未验。REL 0/5、3.0.0 NO-GO 不变。

## 八、自行决定登记

| 事项 | 候选 | 决定、理由与影响 |
|---|---|---|
| 打包组织 | 扩展旧大流水线／独立 Mac 工作流 | 独立；固定相同工具链，避免模拟器/P47 历史失败阻断单独打包，不改变原测试工作流的结论或触发。 |
| 来源模板 | 放入可下载链接／保持未发布 | 下载地址始终空；只登记候选实物，CI 链接仅作为内部证据。 |
| 实物比较 | 为一致化而重编/改数／对两份 IPA 逐层比对 | 核整包 SHA、条目内容、ZIP 元数据、plist 和主程序 UUID；不同只列实测，不猜未记录因素，不覆盖 P9。 |
| 签名边界 | 用真机验证此次通过／只作准备 | 不申请设备、账号、证书，不签名。严格结构校验不能代替 AltStore 真机识别。 |
| 文档归档 | 改历史回执／独立本轮 | 保留 P0–P9 和所有历史 FAIL，映射只扩展有证新范围。 |

## 九、未完成／未验证

默认分支不变；手动派发未验证。无真机 AltStore 识别、安装、Apple 签名、到期续签或真实登录。没有改官网公开下载、P46 历史回填、生产或 RC。未关闭 iPad 超时和 P47 核心失败。不能以单项打包证据兑换苹果矩阵或阶段门。

## 十、诚实边界

只允许候选分支和 GitHub Mac CI，artifact 不是发布地址，不触碰 main、冻结 RC、生产、任何 Apple 凭据/证书、真实交易或发钥。未合入、未部署、未发布、未签批准。三端与苹果发布顺序不变。
