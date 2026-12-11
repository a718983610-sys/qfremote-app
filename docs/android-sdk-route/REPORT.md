# 安卓 SDK 路线自决＋安装执行报告

执行日期：2026-12-11（UTC；命令时间以原始日志为准）。

**本包结果：PARTIAL / BLOCKED_REUSABLE_TOOLCHAIN_NOT_AVAILABLE。路线已决定，仓库冻结底版已核实，输入完整性及当前 curl 网络路径已验证；SDK 三件未安装，sdkmanager 验收 NOT_RUN，不满足整包 PASS。**

## 1. 请求、材料与执行边界

本次按用户“按附件 ZIP 内的任务书执行，并发回成果全文”的请求执行。00-TASK.md 为当前任务；01–03 是历史交付证据；04 的“等待 GPT 裁决”已被 00 的自行决定条款替代，仅作背景；05 只在当前任务引用的工具链、版本和安全边界内适用。历史文件中未授予 commit/push 的旧条款，不覆盖本次 00 明确授权的工作分支提交和推送。没有执行历史附件中的 APK 构建、应用测试或发布步骤。

输入 ZIP 为 `codex-small-a1-android-sdk-route-20261211.zip`，42,847 B，SHA-256 `c186bfd7f19b34b0d95f422f98ad1a25deab4c4a4c5c96d846cd23fc737378a2`。8 个成员，ZIP CRC 通过；MANIFEST.md 登记的 00–05 共 6 件，实测字节、LF 行数、SHA-256 全部一致，6/6 PASS。附件已完整阅读。MANIFEST.md 与 ASSEMBLY-NOTE.md 是另两个成员，不冒称为清单登记的第 7、8 项。

日志 `input-integrity` 首轮因本轮核验脚本未处理行数 `1,072` 的千位逗号而 exit 1；此前已经逐件完成字节与 SHA 核对。修正数字解析后，`input-integrity-corrected` exit 0，6/6 全通过。两轮原始输出均保留；这是本轮核验脚本错误，不是输入摘要不符。

## 2. 冻结底版与工作分支

- 远程：`https://github.com/a718983610-sys/qfremote-app.git`。
- 仅克隆 `3.0` 分支；独立核实 `origin/3.0` 完整提交为 `d0a08ed3a70fccd26eb278b50bace4c266a77e1f`。
- 先切 detached 冻结提交并核对 HEAD，再创建 `ci/android-sdk-route`。创建前远端该工作分支不存在。
- 未以 main 为底版。实际更改仅放在 `docs/android-sdk-route/`，未修改 android-app/、工作流、依赖或其他产品文件。
- 冻结底版 android-app Git tree 为 `b8832edd54d79fd052827da9349df244e5070b41`；交付前执行工作树及暂存区差异检查，检查结果另存 TRANSPORT 日志。

最终提交、推送退出码和交付时的分支 HEAD 由外层 `DELIVERY.json` 与 `TRANSPORT/` 原始日志登记。报告不把自身尚未生成时的提交号写成最终 HEAD，也不为嵌入自身提交号循环修改交付物。

## 3. 当前环境与阻断证据

本次连接的环境 ID：`ccarenv_b64_Y2NhcmVudl9mZDVlNDE5NDc5NDQ4MTkxYmRkNjQ2NzA0ZjdjOGEyNw`，工作目录 `/workspace`。环境状态显示运行中、网络 unrestricted 且 enforced。当前环境实测 Linux x86_64，可用空间 7,954,366,464 B，大于 6 GiB；该数字是本轮预检值，不是历史值。

关键原始输出：

```text
JAVA_HOME=<UNSET>
ANDROID_HOME=<UNSET>
ANDROID_SDK_ROOT=<UNSET>
FLUTTER=<UNSET>
flutter=None
dart=None
java=/usr/bin/java
java_realpath=/usr/lib/jvm/java-21-openjdk-amd64/bin/java
sdkmanager=None
adb=None
```

在 `/workspace /opt /home/agent /tmp /mnt /media /usr/local /usr/lib/jvm` 搜索指定可执行文件与环境续接文件，只发现上述系统 Java。该 find exit 1，stderr 为 `/tmp/codex-daemon-1000: Permission denied`；因此不宣称“全盘无遗漏”。另一次在不含该受限目录的常见安装根搜索 `.qfr-toolchain`、`temurin*`、`cmdline-tools` 等目录，exit 0，stdout 为空。

历史材料提到的 `/home/agent/workspace/qfremote`、`/workspace/qfremote` 和本次 checkout 中的 `.qfr-toolchain` 均不存在。预期位置的 Flutter、Temurin Java、Temurin cacerts、sdkmanager 四项可执行／可读检查均 exit 1。完整命令、空 stdout/stderr 和退出码都保存，而不是编造版本输出。

因此，本轮未能复用附件 01 所述的 Flutter 3.47.8、Temurin 17.0.21.1+2、cmdline-tools 12.0。附件 01 的历史 READY 结论保留；它不证明本次新连接环境也具有这些目录。已向用户询问原环境或安装位置，编制此快照时尚未获得可用路径。

按“绝不重装、不用系统 Java 代替 Temurin”的硬约束，没有重新下载这三套工具，没有运行系统 Java 或系统 keytool 来顶替。SDK 安装阻断发生在复用前置条件，不是配额耗尽，也不是再次证实了历史下载故障。

## 4. A1 诊断证据链

| 诊断项 | 实测与原始日志 | 判定及限度 |
|---|---|---|
| 网络与精确仓库地址 | `google-repository-manifest`：curl exit 0，最终 HTTP 200，ssl_verify_result=0，完整 GET 390,585 B | 当前继承代理／系统 CA 的 curl 路径可获取官方清单；不是只探测域名根目录 |
| 代理配置 | `environment`：HTTP_PROXY、HTTPS_PROXY 及小写项均为 `http://proxy:8080`；NO_PROXY 为 localhost、127.0.0.1、::1 | 当前配置存在；没有改写这些变量，也未绕过代理；不能据此断言历史 Java 自动使用或忽略了它 |
| 当前系统 CA | `proxy-ca-certificate` exit 0；`proxy-ca-system-trust` exit 0，输出 CA 文件 `: OK` | 当前环境代理 CA 可由当前系统 CA 集验证；这不等于 Temurin cacerts 已信任它 |
| 原 Temurin 的 Java CA | `temurin-required-cacerts` exit 1；Temurin 目录未找到 | NOT_VERIFIED，未执行其 keytool、Java HTTPS 或证书链诊断 |
| 包是否存在 | `package-selection` exit 0，从完整官方 XML 解析出三件稳定候选 | 排除“本轮官方清单根本没有这三件”的说法；未证明旧 sdkmanager 能解析该清单 |
| 原 sdkmanager 故障复现 | `sdk-expected-path` exit 1，命令不存在 | 原安装失败未复现；没有把缺少程序的失败冒充原清单下载错误 |

官方地址：`https://dl.google.com/android/repository/repository2-1.xml`。保存原始 XML 和响应头；XML SHA-256 为 `a7f6a7d16d944d4db506cb826a2ffca7a3e8d65023026e627ddd9f7f9336c398`。

当前环境代理 CA 的公开 SHA-256 指纹为 `C7:1B:4D:1E:9D:77:75:C5:38:C6:88:AB:10:CE:A9:CE:41:7D:73:12:E8:98:38:F9:D1:5F:F7:32:56:CD:7F:C3`，有效期 2024-12-03 至 2034-12-01。交付仅含命令输出和指纹，不含证书文件或私钥。

**历史故障根因仍未证实。** 当前证据只能证明本轮 curl 网络、系统 CA 和官方仓库对象可用；缺少原 Temurin／sdkmanager，无法在相同 Java 上验证代理与 CA 的因果关系。没有将“代理／Java CA 兼容性”从待验证方向改写成已证实根因。

## 5. A2 自行决定登记

| 编号 | 决定 | 依据与执行状态 |
|---|---|---|
| D01 | 当前任务以 00 为准；04 的等待裁决流程不再执行 | 当前任务已明确授予路线自决；不再等待 GPT |
| D02 | 保留历史工具链身份，未找到时阻断安装，不重装、不用系统 Java 替代 | 当前任务硬约束；本轮可访问目录的实测证据 |
| D03 | 只启用一条官方 HTTPS 安装路线 A；不启用第三方 Android 镜像 | 官方精确清单本轮已成功取得；05 的 Flutter 镜像名单不扩展为 Android 镜像授权 |
| D04 | A 路线显式使用当前继承代理参数，保留 TLS 验证；Temurin 原信任库先核实，不自动导入 CA 或更改全局配置 | 代理端点已实测；Java 信任状态尚未知。若出现 TLS／证书异常则停工 |
| D05 | 锁定 platform-tools 37.0.3、API 36 平台修订 2、build-tools 36.0.0，排除 preview 和 ext 候选 | 00 未提供 platform-tools 数值版本，依据本轮官方 channel-0 元数据自行冻结；未安装、未升级已有组件 |
| D06 | A 最多 2 次完整尝试；总上限 2 次，低于任务允许的 6 次；本轮实际 0 次 | 仅对超时、429、5xx 等可恢复失败允许第二次；404/410 不重复同一对象；安全／完整性异常直接停止 |
| D07 | 不默认补送离线 SDK，不下载无执行前提的三件二进制 | 本轮缺的是必须复用的执行工具链，不是已证实的组件下载供应不足；现无理由增加大文件或未知来源 |
| D08 | 只提交记录文档；不为满足“CI 自动跑”的文字去改工作流或触发 APK 工作流 | 冻结底版实际触发器不匹配本次文档分支；APK 不在本包范围 |
| D09 | 按 PARTIAL 交付已完成工作，明确 K1/K3 缺口 | 不用“基本完成”覆盖 NOT_RUN；不以历史 READY 冒充本次运行成绩 |

此处只有一条启用的安装路线，故“源与顺序”确定为官方 A，无镜像 B/C。任务要求的是每路线不超过 2 次、总计不超过 6 次，并不要求耗尽全部次数。

固定包目标如下，完整记录见 PACKAGE-LOCK.json；字节数和 SHA-1 是官方清单登记值，**不是本轮下载二进制的实测成绩**。

| 包名 | 冻结修订 | Linux 对象 | 官方登记字节 | 官方登记 SHA-1 |
|---|---|---|---:|---|
| platform-tools | 37.0.3 | platform-tools_r37.0.3-linux.zip | 9,571,024 | e1579b288a7ae4e9bc28dedec6a154d78b3c04ed |
| platforms;android-36 | 2（规范化 2.0.0） | platform-36_r02.zip | 65,878,410 | 2c1a80dd4d9f7d0e6dd336ec603d9b5c55a6f576 |
| build-tools;36.0.0 | 36.0.0 | build-tools_r36_linux.zip | 63,737,259 | b0b6376977657e8ad9b969bacf4093601da2c6fb |

对象均位于 `https://dl.google.com/android/repository/`。官方 XML 提供的是 SHA-1，未把它写成官方 SHA-256。交付文件本身另以实算 SHA-256 登记。若恢复的原环境已有与本锁定值冲突的组件，停止并登记，不自动覆盖；续作前必须重核远端稳定版本是否仍与锁定值一致。

## 6. A3/A4 安装与验收

**本轮三件二进制下载 0，完整安装尝试 0，三件安装均 NOT_RUN。** 未重新安装或更新 cmdline-tools。以下是确定的续作命令要求，不是本轮命令输出，也不是可脱离前置条件盲跑的脚本。

1. 恢复原环境／原已装目录后，加载其原有续接配置。使用其真实绝对路径，核实 Flutter 3.47.8 stable／Dart 3.13.7／Framework `737ba8f885dc774b53b442759999a312c9461e4e`，Temurin `17.0.21.1+2`，cmdline-tools `Pkg.Revision=12.0`。不重新安装。若历史 cmdline-tools 压缩包仍在，须核其 153,607,504 B 和任务书 SHA-256；若原包已清理，明确未复核压缩包摘要，不伪造文件。
2. 只使用原 Temurin 的 java/keytool，先核原 truststore 对当前 HTTPS 链的信任；保留只读诊断输出。若 TLS／证书核验失败，停止，不降低验证、不自动导入 CA。当前环境的 CA 指纹不能当作原环境的实测指纹。
3. 令 `SDK` 为恢复目录中的 Android SDK 根、`SM` 为其中的 cmdline-tools/latest/bin/sdkmanager；ANDROID_HOME／ANDROID_SDK_ROOT／ANDROID_USER_HOME 使用原工作区路径，不能改 HOME。若恢复到不同环境，重新读取其继承代理，不照抄本轮 `proxy:8080`。
4. 若仍是本轮已核实代理，保存下列命令的完整 stdout、stderr、退出码；源列表必须成功，且稳定版本与 PACKAGE-LOCK.json 一致。platform-tools 包名本身不编码版本，所以不能仅凭包名宣称已锁住远端最新版本。

```bash
"$SM" --sdk_root="$SDK" --proxy=http --proxy_host=proxy --proxy_port=8080 --channel=0 --verbose --list
"$SM" --sdk_root="$SDK" --proxy=http --proxy_host=proxy --proxy_port=8080 --channel=0 --licenses
"$SM" --sdk_root="$SDK" --proxy=http --proxy_host=proxy --proxy_port=8080 --channel=0 \
  "platform-tools" "platforms;android-36" "build-tools;36.0.0"
"$SM" --sdk_root="$SDK" --list_installed
"$SM" --sdk_root="$SDK" --proxy=http --proxy_host=proxy --proxy_port=8080 --channel=0 --list
```

许可证须读实际条款后按本次安装授权处理并保留交互；不以缺清单时空泛的“All licenses accepted”代替安装验收。一轮完整尝试从取清单到许可证、安装、验证；诊断 GET 不计作完整安装尝试，也不由 SDK manager 自行无限重启。第二轮只允许恢复性传输失败后再执行，最多共 2 轮。

成功必须同时满足：两次列表命令 exit 0；最终远端列表无 `Failed to download any source lists` 等警告；本地表有三件且修订值完全一致；source.properties／package.xml、adb 版本及 build-tools 版本实测一致。即使 exit 0 但仍有取源警告，也不算 K3 PASS。若源或实际安装版本漂移，停止，不使用新版本继续。

本轮以上 java、keytool、sdkmanager、adb 及 aapt 验证全部 NOT_RUN；没有伪造 `.exit=0`、本地安装表或二进制 SHA。

## 7. 逐项验收与未完成清单

| 项目 | 本轮状态 | 原因／证据 |
|---|---|---|
| A1 / K1 诊断 | PARTIAL | 当前网络、代理、系统 CA、仓库地址有原始输出；原 Temurin CA 与原失败复现未完成，历史根因未证实 |
| A2 / K2 路线决定 | PASS（决定项） | 官方源、顺序、三件版本、最多 2 次、停止条件和 D01–D09 已登记；不代表安装 PASS |
| A3 三件安装 | NOT_RUN / BLOCKED | 必须复用的工具链未找到 |
| A4 / K3 安装验证 | NOT_RUN / BLOCKED | 没有可运行的授权 sdkmanager；curl 200 不替代 sdkmanager --list |
| K4 报告内容 | PASS（文档项） | 决定、诊断、验证状态及缺口完整列出 |
| A5 Git 与 ZIP 交付 | 以外层传输实测为准 | 最终 HEAD、push、ZIP 全文件清单和摘要在 DELIVERY.json／TRANSPORT 中 |

下一执行条件是找回原已装环境或提供其可访问安装位置；这不是需要重新裁决下载路线。条件满足后先验身份，再按上述路线执行 A3/A4。当前没有权限据“找不到”自行重装。K1/K3 未全部满足，整包不得标 PASS。

APK 构建、pub get、analyze、应用测试、模拟器／真机、验包、签名均 NOT_RUN，不在本包施工范围。未产生新 APK，也未使用旧 APK。REL 0/5、3.0.0 NO-GO 保持。

## 8. CI、源码与交付说明

冻结底版只含 3 个工作流：android.yml 和 design-tokens.yml 的 push 分支是 main／lea-local-agent，另有路径过滤；android-shots.yml 仅 workflow_dispatch。因此本次 `ci/android-sdk-route` 上的文档推送不匹配这些触发条件。没有修改工作流或手动触发构建；没有任何 CI 通过成绩可登记。传输阶段另做实际查询时，以 TRANSPORT 返回为准。

交付证据快照提交到 `docs/android-sdk-route/`。LOGS 中每条实际执行命令均有 argv、cwd、UTC 起止时间、退出码、独立 stdout/stderr；未运行的动作只列状态，不生成虚假原始日志。SCRIPTS 保留本轮核验与日志采集程序；INPUT 保留附件原文及原清单。环境工具链、下载缓存、证书文件、keystore、密码、签名凭据均不进入交付。

仓库证据快照由 MANIFEST.sha256 逐件实算；最终 ZIP 外层新增的传输记录、最终提交身份及本报告由 DELIVERY-MANIFEST.sha256 覆盖，清单自身按惯例排除。外层 ZIP 的字节和 SHA-256 在回复中登记，避免自引用。提交、推送和打包结果据实回填于外层身份记录；交付后不再修改该包。
