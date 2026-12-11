深度思考一下。

# 安卓 Android SDK 安装路线裁决任务书

## 一、背景与现状

Codex 安卓重喂补正包第三次交付已取回，结论 **PARTIAL / BLOCKED_ANDROID_SDK_INSTALL**：

- Flutter 阶段已达 FLUTTER_SDK_READY，专项核对表 12/12；Temurin JDK 17.0.21.1 已就绪。
- Android SDK 未安装 platform-tools / API 36 / build-tools 36.0.0；未产生新 APK；未执行应用测试或构建；源码修改 0（kBuildDate 亦未改）。
- 本次停工是按任务书 §3.3 停的，不是 Codex 撂挑子：原规矩是任一步失败即停工（Flutter 下载环节已由 GPT 裁决改为限定重试与路线切换，其余步骤仍按原规矩）。下一轮须先由 GPT 定 Android SDK 路线，再重喂 Codex。

## 二、阻断证据（原文转录，自随附 REPORT.md）

cmdline-tools 下载成功：153,607,504 B，实际 SHA-256 `2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258`，source.properties 实测 Pkg.Revision=12.0。

安装命令：

```
<workspace SDK>/cmdline-tools/latest/bin/sdkmanager --sdk_root=<workspace SDK> platform-tools platforms;android-36 build-tools;36.0.0
```

退出码 1，失败原文：

```
Warning: Failed to download any source lists!
Warning: IO exception while downloading manifest
Warning: IO exception while downloading manifest
Warning: Failed to find package 'platform-tools'
```

失败后仅执行只读 `sdkmanager --verbose --list_installed`（exit 0），无 API 36 / build-tools / platform-tools 安装表；没有再次执行安装、没有切 Android 镜像、没有降低 TLS 验证。

根因未定，REPORT.md 原文：“系统存在继承的 HTTP(S) 代理及 CA 设置，但本次 Java 命令未显式配置 proxy 参数；代理/Java 信任配置的兼容性是待验证方向，**尚无证据将其定为根因**。”没有把猜测写成已证实。

## 三、随附证据（本包内 01–03 号件）

- 01-REPORT.md：15,584 B，SHA-256 `587bf204f53b078abb5dc67693e48b162df97a3bafffbb06cc9511e0326775d0`（第三次交付 REPORT.md 原文）。
- 02-SOURCE-DIFF.txt：229 B，SHA-256 `41a0bae89e9c582f5c3c285e8378a4ff14520e8d3285b669eaf2e4528785d2c9`（源码改动 0，全文见件内）。
- 03-MANIFEST.sha256：5,158 B，SHA-256 `aaed05c56ad7295475627f44c2183ddc634dbd539d9f58392552c33601252b3e`（第三次交付清单，51 项）。

第三次交付 ZIP 本体：`QFR-ANDROID-TAKEOVER-DELIVERY-20261210.zip`，84,789 B，SHA-256 `1cac61bd438110adc0814cb226ed561af73e0ab62fbd3626fc903baf5ee18d12`（已从 Drive 中转文件夹重新下载核对一致，见 MANIFEST.md 注记；ZIP 本体未放入本包）。

诚实登记：清单 51 项中，除 REPORT.md 与 SOURCE-DIFF.txt（已直接读全文并逐项比对 SHA）外，其余 49 项只核对了清单登记 SHA 与 ZIP 成员在位，未解压逐项比对包内文件字节与 SHA。内层验真仍等站长定夺，本包不借组包之名绕过——其余 49 项一律未解压、未提取、未运行。

## 四、请裁决的五问

Q1：sdkmanager 取不到源清单的根因判定。请按证据链判定：是网络不通、代理配置、Java CA 信任、还是仓库地址问题？要求逐项给出可执行的诊断命令与判定标准，不要猜、不要只列可能性不给结论。

Q2：固定安装路线。请给出确定的安装路线：下载源（官方／镜像，二选一并定顺序）、精确包名与版本（platform-tools、platforms;android-36、build-tools;36.0.0）、每条路线最多几次完整尝试、合计最多几次。404 不重复请求同一不存在对象，安全或完整性异常直接停工。

Q3：已装好的 cmdline-tools 12.0 是保留还是重装？已下载的 153,607,504 B 压缩包（SHA-256 `2d2d5085…`）与已解压目录是否继续复用？复用前须核对哪些身份？

Q4：离线 SDK 组件是否可作后备？在什么条件下才允许父线单独补送离线 SDK 组件包（platform-tools／API 36／build-tools 36.0.0 的离线包及校验文件）？默认不带还是随下一包带？

Q5：一步一命令的可执行路线。请按 Q1–Q4 的结论，写出替代原任务书 §3 第 3 步（Android SDK 安装）的完整执行命令序列：诊断、下载、校验、解压／安装、版本与安装表验真，每步含成功判定（退出码、输出关键字、SHA 或安装表），任一步失败即按 §3.3 停工。

## 五、硬约束

- 不许换版本、不许降级：Android API 36、build-tools 36.0.0、platform-tools 版本锁定，不升级、不降级。
- 不许用系统 Java 代 Temurin：JDK 仍为 Temurin 17.0.21.1，不用系统 OpenJDK 21 或其他 JDK 代替。
- 不许恢复旧 APK：不得把 2026-11-20 旧 APK 当作新交付，不得跳过工具链去构建。
- 不许只给“再试一次”：没有诊断依据、没有固定路线、没有成功判定的回答不算裁决。
- 本裁决不新增安卓构建、测试、源码修改、合入或发布授权；REL 0/5、3.0.0 NO-GO 不变；冻结 RC 不变；线上 2.4.4 不变。
- 本轮只批 Android SDK 安装路线；安装验收以 Codex 工作区实测为准。

登记号：QFR-300-ANDROID-SDK-ROUTE-20261211-001

任务书结束。
