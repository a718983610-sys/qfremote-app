深度思考一下。

# 安卓 SDK 路线自决＋安装（Codex 主施工，小包）

登记号：QFR-300-A1-SDK-ROUTE-20261211-001

## 背景与授权边界

- 安卓第三次交付 PARTIAL／BLOCKED_ANDROID_SDK_INSTALL（附件 01 原文）：Flutter 3.47.8 READY（专项 12/12）、Temurin JDK 17.0.21.1 已就绪；Android SDK 未安装 platform-tools／API 36／build-tools 36.0.0；未产生新 APK；源码改动 0。
- 阻断原文：cmdline-tools 12.0 已下载验证（153,607,504 B，SHA-256 `2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258`）；安装命令 `sdkmanager --sdk_root=<workspace SDK> platform-tools platforms;android-36 build-tools;36.0.0` 退出码 1，失败原文 “Failed to download any source lists!”、“IO exception while downloading manifest”、“Failed to find package 'platform-tools'”。根因未定（附件 01 原文：代理／Java 信任配置兼容性是待验证方向，尚无证据定为根因）。
- 原路线：SDK 路线裁决包已发 GPT（附件 04 为当时的任务书），检查任务已停，裁决未到。新口径（站长 2026-12-11 亲令）：不再等 GPT，路线由你（Codex）自决，父线验真据。
- 本包只做：路线自决＋SDK 三件安装验证。APK 构建明确不在本包（下一小包）。
- 复用云工作区已装环境（Flutter 3.47.8、Temurin 17.0.21.1、cmdline-tools 12.0），绝不重装。
- 本包是小包（站长 2026-12-11 亲令：5 小时额度不多时喂小包，把剩余额度用完；优先仓库直做，进度以提交形式留在仓库里，额度耗尽也不丢）。做到额度用完为止；额度没了，先把已完成部分提交＋整包交付再停，父线接手。不要做到一半无声消失。

## 一、基底（写死，不许另起底版）

- 远程：`https://github.com/a718983610-sys/qfremote-app.git`。三端工作底版 `origin/3.0 @ d0a08ed`（冻结底版，完整头 `d0a08ed3a70fccd26eb278b50bace4c266a77e1f`）。**main 不是底版**，绝不以 main 为基底。
- 工作法：clone 仓库 → 切 `origin/3.0`（核对 HEAD 为 `d0a08ed`）→ 建新分支 `ci/android-sdk-route` → 环境施工＋写记录 → 提交 → push，CI 自动跑。绝不碰冻结 RC 与主分支；绝不推生产分支；绝不合入。
- `android-app/` 在仓库里就是最新，未动过；本包不改 `android-app/` 代码（SDK 安装是环境工作，改动只限环境＋分支内记录文档）。

## 二、工作合同

### A1 证据链诊断

- 读附件 01～05，核对字节与 SHA（见 MANIFEST.md），不一致停下回报。
- 按附件 01 的失败原文复现诊断：网络、代理配置、Java CA 信任、仓库地址逐项跑诊断命令并记录原始输出；根因未证实前不写“已证实”，只写证据与排除项。

### A2 自决安装路线

- 自己定路线：下载源（官方／镜像＋顺序）、精确包名与版本（platform-tools、platforms;android-36、build-tools;36.0.0）、每条路线最多 2 次完整尝试、合计最多 6 次；404 不重复请求同一不存在对象；安全或完整性异常直接停工。决定与依据列入 REPORT.md 的「自行决定登记」。

### A3 安装三件

- 按 A2 路线安装三件；每步记录命令、退出码、原始输出。

### A4 安装验证

- `sdkmanager --sdk_root=<workspace SDK> --list_installed` 退出 0，三件在表，记录版本号；`sdkmanager --list` 能取到源清单（不再报 Failed to download any source lists）。

### A5 落盘＋报告

- 路线决定＋环境状态＋验证日志＋REPORT.md 提交到分支 `docs/android-sdk-route/`；MANIFEST.sha256 逐件实算。

## 三、实现方案决定权（站长 2026-12-11 亲令）

- 路线、诊断方法、重试组织由你自行决定，在本任务书与附件 05 路线约束内。
- 遇拿不准的口径，不要写成“待 GPT 裁决”：你自己定，写清决定与依据，列入交付报告的「自行决定登记」。父线只验真据，不再送 GPT。
- 不许改写历史成绩、不许虚构证据、不许用“基本完成”掩盖 NOT_RUN。

## 四、禁区（硬约束）

- 不换版、不降级；不用系统 Java 代替 Temurin；不恢复旧 APK；不许只写“再试一次”当结论；不新增授权。
- keystore、密码、签名凭据永不进包；正式发布签名归父线。
- 不改 `android-app/` 代码；不合入、不部署、不碰生产、不碰真钱。

## 五、验收合同

- K1：诊断逐项有原始输出，根因判定有证据链（或明确写未证实）。
- K2：路线决定完整（源＋顺序＋包名版本＋重试上限），决定登记完整。
- K3：sdkmanager 取源清单退出 0；三件安装在表，版本逐项登记。
- K4：REPORT.md 含决定、诊断、验证、未完成清单。
- 四组全部满足才算本包 PASS；APK 不在本包验收内。

## 六、证据要求

- 全部命令原始输出（命令、退出码、stdout／stderr 原文）；分支 HEAD、逐文件 SHA（MANIFEST.sha256 逐件实算）。
- 自行决定登记逐条完整；未完成／未验证清单如实列。

## 七、交付物

- REPORT.md＋路线决定＋环境状态＋验证日志＋MANIFEST.sha256，全量打包 ZIP（含 00-TASK.md 副本与 MANIFEST.md）。
- 优先 push 到分支 `ci/android-sdk-route`，回复写明分支、提交号、ZIP 文件名、字节、SHA-256。
- 推不上去就按老办法传 ZIP 交付，别卡住：上传 Drive 中转文件夹，回复写明 ZIP 文件名、字节、SHA-256，然后停工待命。
- 交付后不许继续改动交付物。

## 八、边界

- 本包只做 SDK 路线＋安装验证。APK 构建、合入、发版、部署、签名、真钱、生产数据归父线／下一包。
- REL 0/5、3.0.0 NO-GO 不变。
- 额度纪律：做到周额度用完为止；额度没了，先把已完成部分提交＋打包整包交付再停，父线接手。

## 材料（随消息附 ZIP，共 6 件：00–05 号件）

| # | 文件 | 字节 | 说明 |
|---|---|---|---|
| 00 | 00-TASK.md | 见 MANIFEST | 本任务书 |
| 01 | 01-THIRD-DELIVERY-REPORT.md | 15,584 | 第三次交付 REPORT 原文（阻断证据） |
| 02 | 02-SOURCE-DIFF.txt | 229 | 第三次交付源码改动（0 改动） |
| 03 | 03-THIRD-DELIVERY-MANIFEST.sha256 | 5,158 | 第三次交付清单（51 项） |
| 04 | 04-SDK-ROUTE-OLD-TASK.md | 5,221 | 原 SDK 路线裁决任务书（已改自决，仅作背景） |
| 05 | 05-FLUTTER-ROUTE-RULING.md | 61,773 | Flutter 下载路线裁决（环境约束依据） |

任务书结束。
