# QFRemote 3.0 · 安卓 Flutter 下载路线正式裁决书（GPT 全文取回存档）

- 裁决登记号：QFR-300-ANDROID-FLUTTER-ROUTE-20261211-001
- 上位任务书：QFR-300-ANDROID-TAKEOVER-20261210-001
- 裁决日期：2026-12-11
- 裁决方：GPT
- 裁决范围：Q1～Q5，安卓 Flutter 下载路线专项。
- 发送：2026-12-11 11:51 JST，短派单加唯一 ZIP（android-flutter-route-materials.zip，21,584 B，SHA-256 a5e2b1ffc2e653626f2fcdd07cbef3263c51ccc90154d00e3424e10ad8598e52）发进 ChatGPT「QFRemote 项目」对话。
- 取回：2026-12-11 12:32–12:35 JST，父线直接开页面取回（取回检查任务首轮撞临时限制刷 48 次未打开，轮次合并取消，父线接手；页面第 4 次刷新打开）。GPT 思考时长 2m 5s。末尾结束标记在位：「——QFRemote 3.0 安卓 Flutter 下载路线正式裁决书全文结束——」。状态 ISSUED，下载路线 APPROVED_WITH_CONDITIONS。
- 取回局限（诚实登记）：正文按页面显示逐字取回；以下长代码块页面视图截断，未能逐字取回全文：§4.4 REPORT YAML 块、§5.2–5.4 curl 探测命令、§5.6 printf SHA-256 校验命令、§7.2 环境检查命令、§7.3 工具链目录建立命令、§7.4 完整下载切换 Bash 脚本（仅开头可读）、§8.1 日志树块、§6.4 离线补送结构、第十一章 YAML 登记（仅开头可读）；§8.2 清单后两项在页面截断处未能逐字取回。回复内交互选项（复制按钮、§6.2 三个滑杆、§8.2 十二个复选框 0/12、内嵌画布文档）未点开，见本档末尾「交互选项记录」。

---

## 第一章　总体裁决

已经查明关键原因：Flutter 3.47.8 真实存在，原任务书指定的 SDK 下载 URL 路径错误，多写了一层 flutter/。
这不是 Flutter 3.47.8 未发布，也没有证据表明必须升级或降级 Flutter 才能继续安卓项目。
本轮进一步直接取得了 Flutter 官方 Linux SDK 发布清单，其中包含 3.47.8 的完整版本、发布日期、Dart 版本、框架提交及官方 SHA-256。

最终路线裁决：下载路线批准；两次下载阻断原因：磁盘不足／URL 错误；Flutter 3.47.8 stable；Dart 3.13.7；最新 stable（12月11日）3.50.3；是否升级或降级：否；首选路线：正确官方 SDK 地址；备用路线：可信镜像，同一 SHA；离线 SDK 随包：默认不带；产品版本：3.0.0+30000 不变；REL 0/5；3.0.0 发版 NO-GO。
**不需要站长在多个下载方案中再次作选择。**本轮确定唯一主路线、固定顺序的备用路线以及明确停工条件。
但下载路线批准不等于安卓构建、测试或发版通过。本轮尚未在 Codex 工作区实际下载完整 SDK。

## 第二章　实收材料与证据完整性核验

### 2.1 ZIP 整体身份

本轮实际读取：android-flutter-route-materials.zip，完整阅读 00 号任务书至 L45「任务书结束」，并读取 03 号原接手任务书全部298行。
ZIP 文件大小 21,584 B；ZIP 成员数 7；MANIFEST 登记材料 6；字节数核验 6/6 PASS；LF 行数核验 6/6 PASS；SHA-256 核验 6/6 PASS；ZIP CRC PASS；原件修改 无。
ZIP 完整 SHA-256：a5e2b1ffc2e653626f2fcdd07cbef3263c51ccc90154d00e3424e10ad8598e52

### 2.2 逐件核验登记

- 00｜00-TASK.md｜5,734｜45｜PASS
- 01｜01-BLOCKED-404-EVIDENCE.md｜1,997｜28｜PASS
- 02｜02-PARENT-VERIFY-DELIVERY-2.md｜5,174｜50｜PASS
- 03｜03-TAKEOVER-TASK.md｜18,501｜298｜PASS
- 04｜04-PARENT-VERIFY-DELIVERY-1.md｜3,431｜50｜PASS
- 05｜05-EVIDENCE-NOTE.md｜2,135｜24｜PASS
- MANIFEST｜MANIFEST.md｜1,319｜12｜可正常读取

### 2.3 历史 BLOCKED 结论

两次 Codex 停工均符合当时接手任务书的要求。
第一轮：可用磁盘仅313,929,728 B（299.39 MiB），BLOCKED 成立。
第二轮：可用磁盘7,954,886,656 B，但指定 SDK URL 返回404，BLOCKED 成立。
下一轮：使用本轮纠正的 URL 和固定下载路线，允许按下载专项继续。
第二轮磁盘已经超过6 GB及6 GiB，因此不能继续沿用第一轮磁盘不足作为第二轮停工原因。
同时，依据05号件 L16～L20，第二轮原交付 ZIP 未进行内层验真，原始临时文件已经灭失。本轮接受父线留下的外层原文记录作为下载诊断证据，但不冒称已经核验其内层全部19项文件。

## 第三章　Q1：地址错了，还是版本错了？

裁决：地址错误。Flutter 3.47.8 确实是已经正式发布的 stable 版本。

### 3.1 原始错误地址与正确地址

原错误路径：https://storage.googleapis.com/flutter_infra_release/flutter/stable/linux/flutter_linux_3.47.8-stable.tar.xz
01号件 L11：HTTP 404、NoSuchKey、curl退出码22。
正确官方路径：https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz
准确而言，错误在于 SDK 对象路径应使用 releases/，而不是 flutter/。
官方 Linux SDK 版本清单中明确登记："base_url":"https://storage.googleapis.com/flutter_infra_release/releases"
同时，3.47.8 对应的 archive 字段为："archive":"stable/linux/flutter_linux_3.47.8-stable.tar.xz"
将两者拼接，即可得到正确的官方地址。

### 3.2 Flutter 3.47.8 官方发布身份

以下为本轮直接从官方 Linux 发布 JSON 核定的记录，而非根据第三方文章猜测。
Flutter 3.47.8；Channel stable；Dart SDK 3.13.7；架构 Linux x64；发布时间（UTC）2026-10-23 19:02:25.384067；发布时间（北京时间）2026-10-24 03:02:25.384067；Framework revision 737ba8f885dc774b53b442759999a312c9461e4e
官方 SDK 压缩包 SHA-256：baf7dcc5a3dbba60fe863bf493a6cf203195621f7786eaa5a1bba02cd0d87dd2
来源：Flutter 官方 Linux 发布清单。
因此，后续不论从 Google 官方存储、可信镜像还是离线交付取得 SDK，均必须与上述官方摘要完全一致。

### 3.3 版本清单正确地址

https://storage.googleapis.com/flutter_infra_release/releases/releases_linux.json
本轮已经成功通过公开网页检索读取该 JSON，并非仅提供推测地址。
此前版本清单也返回404，进一步说明应先纠正对象路径，而不是直接认定 Flutter 版本不存在。

### 3.4 当前最新 stable 版本

截至2026年12月11日，官方 JSON 的 current_release.stable 已更新为 Flutter 3.50.3，对应 Dart 3.14.3。
Flutter 3.47.8 — 2026-10-23 UTC · Dart 3.13.7 — 本项目固定基线
Flutter 3.47.9 — 2026-10-29 UTC · Dart 3.13.7 — 后续补丁版
Flutter 3.50.0 — 2026-11-11 UTC · Dart 3.14.0 — 后续版本系列
Flutter 3.50.2 — 2026-12-05 UTC · Dart 3.14.2 — 上一稳定补丁版
Flutter 3.50.3 — 2026-12-10 UTC · Dart 3.14.3 — 当前最新 stable
官方3.50.3发布清单时间为2026年12月10日23:52:27 UTC，即北京时间12月11日07:52:27。
部分第三方发布索引仍将3.50.2列为最新版本，本轮以更加及时的官方清单为准。
Q1 最终裁决：URL_PATH_ERROR_CONFIRMED／FLUTTER_3_47_8_RELEASE_CONFIRMED。

## 第四章　Q2：Flutter 版本是否需要更换？

正式裁决：不允许更换。本轮继续锁定 Flutter 3.47.8 stable／Dart 3.13.7。
原接手任务书03号件 L77～L83 已经明确规定工具链版本。既然现在确认该版本真实存在，且404由地址错误造成，就没有必要引入新的版本变量。

### 4.1 工具链正式冻结表

Flutter 3.47.8 stable，保持；Dart 3.13.7，保持；Java Temurin JDK 17，保持；Android SDK API 36，保持；Android Build Tools 36.0.0，保持；cmdline-tools 优先11076708，沿用原任务书替代条件；Gradle Wrapper 8.14.3，保持；pubspec.lock 保留原锁定依赖；QFRemote 产品版本 3.0.0；Android versionCode 30000；Android applicationId com.qfremote.android；签名配置 不得修改。

### 4.2 为什么不直接升级到3.50.3？

因为当前安卓项目尚未完成原基线的第一次可验证构建。如果此时同时升级 Flutter、Dart 和依赖解析环境，后续出现构建或运行失败时，就会难以区分：原项目已经存在的缺陷；Flutter 新版本引入的行为变化；Dart SDK 版本变化；Flutter 插件兼容性变化；Android Gradle 构建兼容问题；新渲染行为对现有 UI golden 测试的影响。尤其是现有安卓输入包已经包含（原文此处截断），工具链应尽量保持与原 CI 基线一致。最新 stable 并不意味着最适合当前冻结项目的稳定版本。

### 4.3 各版本候选正式处置

- Flutter 3.47.8 — 批准 — 原任务书固定基线，官方仍有发布记录
- Flutter 3.47.9 — 暂不批准 — 无必要引入补丁版本变量
- Flutter 3.50.3 — 暂不批准 — 涉及新的 Flutter、Dart 版本组合
- 更早稳定版本 — 不批准 — 无必要降级
- beta／dev／main — 禁止 — 不符合固定稳定基线

如果正确地址及可信镜像均无法取得3.47.8，应当进入下载供应链阻断处置，而不是由 Codex 自动选择其他版本。

### 4.4 REPORT 正式登记位置

依据03号件 L274，Codex 必须在最终 REPORT.md 第3章「工具链实测」记录：[YAML 代码块，页面视图中显示为截断形式：flutter_toolchain: required_version:"3.47.8" required_channel:stable required_dart_version:"3.13.7" requ…]
以上带尖括号的字段是待执行线实测填写的字段，不是本轮运行成绩。
Q2 最终裁决：KEEP_FLUTTER_3_47_8／VERSION_CHANGE_NOT_AUTHORIZED。

## 第五章　Q3：是否存在可用的可信镜像？

正式裁决：批准三条按固定顺序执行的 SDK 下载路线，所有路线下载的文件必须通过同一个官方 SHA-256 校验。

### 5.1 固定路线优先级

- A — Google 官方存储 — 使用纠正后的 releases 路径。— 首选
- B — 中国 Flutter 用户组镜像（CFUG）— Flutter 官方文档明确列出的社区镜像。— 备用一
- C — 上海交通大学 SJTUG 镜像 — Flutter 官方文档列出的另一可信社区镜像。— 备用二
- 统一官方 SHA-256 校验 — 任何来源均不得跳过校验。

镜像的实时可达性仍须由 Codex 工作区实际验证。官方文档认可其社区镜像身份，不保证镜像始终在线或所有历史文件均可下载。
Flutter 官方文档明确介绍了 CFUG 和 SJTUG 镜像，同时提醒用户镜像的长期可用性与安全性不能由 Flutter 团队保证。因此，本轮采用官方发布摘要固定、镜像仅负责提供相同文件的方式。

### 5.2 路线 A：Google 官方存储

首选下载地址：https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz
独立网络探测命令：[Bash 代码块，页面视图中截断显示：curl --head --location --connect-timeout 20 --max-time 60 --silent --show-error --write-out '\nHTTP=%{h…]
HEAD 仅用于网络诊断，不作为文件已经下载成功的证明。最终必须通过完整 GET、文件摘要和版本实测。

### 5.3 路线 B：CFUG 镜像

https://storage.flutter-io.cn/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz
该地址按照 Flutter 官方文档明确说明的 Linux SDK 镜像地址替换方式构造。
探测命令：[Bash 代码块，页面视图中截断显示，与路线 A 相同的 curl --head 探测命令]

### 5.4 路线 C：上海交通大学镜像

https://mirror.sjtu.edu.cn/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz
Flutter 官方文档将 https://mirror.sjtu.edu.cn 列为 SJTUG 的 Flutter 存储镜像基址。具体历史 SDK 对象的可下载性仍须执行线实际验证。
探测命令：[Bash 代码块，页面视图中截断显示，与路线 A 相同的 curl --head 探测命令]

### 5.5 如何理解第一轮网络探测？

04号件 L34 记录：
storage.googleapis.com — 实测 HEAD 状态 400 — 有 HTTP 响应，但未证明具体 SDK 对象可下载
dl.google.com — 302 — 返回重定向，但未证明 Android SDK 可以完整下载
github.com — 200 — GitHub 首页可达，不代表全部 GitHub 资源可达
尤其是（根地址）返回400，不能直接判定 Google 存储网络被封锁。第二轮错误地址返回404，也不能证明正确的 SDK 地址会返回404。因此，当前仍有充分理由优先执行路线 A。

### 5.6 所有路线统一验证方法

无论文件来自何处，必须运行：sha256sum flutter_linux_3.47.8-stable.tar.xz
再执行正式校验：[Bash 代码块，页面视图中截断显示：printf '%s  %s\n' 'baf7dcc5a3dbba60fe863bf493a6cf203195621f7786eaa5a1bba02cd0d87dd2' 'flutter_linux_3…]
预期通过输出：flutter_linux_3.47.8-stable.tar.xz: OK
成功退出码必须为0。
如果 SHA-256 不一致：不允许解压或执行；不允许以镜像自行提供的其他摘要替换官方摘要；不允许关闭 TLS 验证继续下载；停止本次安装，登记供应链完整性异常。

### 5.7 是否改用 GitHub 克隆 Flutter SDK？

本轮不批准该路线。虽然第一轮 GitHub 首页返回200，但克隆 Flutter 仓库后仍可能需要下载 Dart SDK、引擎及其他运行组件。与已经构建好的官方 SDK 压缩包相比，这种方式：Git 仓库及历史占用 — 增加磁盘压力；首次初始化 — 需要补充下载组件；版本身份 — 需要额外校验提交及相关组件；原任务书边界 — 涉及额外仓库获取路线；下载失败面 — 可能从一个网络问题变成多个网络问题。当前没有必要增加第四条复杂路线。
Q3 最终裁决：APPROVE_ORDERED_OFFICIAL_AND_TRUSTED_MIRRORS_WITH_PINNED_SHA256。

## 第六章　Q4：离线 Flutter SDK 是否随输入包交给 Codex？

正式裁决：下一次输入包默认不携带离线 Flutter SDK。只有三条固定下载路线全部失败后，才允许启动限定的离线 SDK 补送方案。

### 6.1 当前空间约束

根据第二轮实际记录：第二轮 Codex 工作区 7,954,886,656 B，可用空间约7.41 GiB；6 GiB 预检硬门；超出硬门约1.41 GiB。
虽然现在通过了6 GB预检门，但整个工作区总空间仍然很有限。后续还需要容纳 Flutter SDK、Temurin JDK、Android SDK、Gradle 缓存、Flutter 依赖、编译中间文件及 APK。

### 6.2 离线包与直接下载的空间比较

SDK 下载与解压空间估算。以下为可调整的空间规划模型，不是 SDK 文件大小的实测结果。
初始可用空间 7.41 GiB；SDK 压缩包大小（假设）1.00 GiB；SDK 解压大小（假设）2.50 GiB。
直接下载并解压：3.91 GiB 剩余；外层输入包＋SDK压缩包＋解压：2.91 GiB 剩余。
离线模型假设外层输入ZIP与内层SDK压缩包同时保留。尚未计入Java、Android SDK、Gradle、依赖及最终编译产物。
将已经压缩的 .tar.xz 再嵌入输入 ZIP，通常也不会带来明显的二次压缩收益。因此，默认直接下载更合理。

### 6.3 为什么不立即准备离线 SDK？

源码输入包 — 直接下载：保持原件；随输入包携带：需要重新制作
文件传输 — 直接下载：SDK 单独获取；随输入包携带：大型输入包整体传输
ZIP 重复占用 — 直接下载：可避免；随输入包携带：可能存在
校验责任 — 直接下载：Codex直接校验官方摘要；随输入包携带：父线与Codex两次校验
当前问题针对性 — 直接下载：直接解决错误URL；随输入包携带：绕开URL问题，但增加交付负担
本轮选择 — 直接下载：采用；随输入包携带：暂不采用
下载线路可以通过官方摘要保证文件身份，却不能保证任何网络环境一定可以完成下载。本轮采用有限次、可诊断、可切换的固定下载流程；不能承诺 Codex 网络必然成功。

### 6.4 若三条路线全部失败，怎么办？

本轮预先确定离线备用处置，不再让站长重新选择方案。
离线备用方案：由父线在具备正常网络及充足磁盘空间的现有受控工作环境中，下载同一个 Linux x64 官方 SDK 压缩包。即使父线下载环境本身不是 Linux，也可以下载 Linux SDK 文件，但不得在其他操作系统上误执行该 Linux SDK。
父线必须：1. 下载原版 flutter_linux_3.47.8-stable.tar.xz。2. 校验官方 SHA-256。3. 记录实际字节数、下载来源及验证日志。4. 将 SDK 作为独立工具链附件交付。5. 保持原安卓接手输入 ZIP 不变，不重新封装整个安卓项目。
建议补送结构：[Plain text 代码块，页面视图中截断显示：ANDROID-FLUTTER-SDK-SUPPLEMENT/ ├── flutter_linux_3.47.8-stable.tar.xz ├── SDK-MANIFEST.sha256 ├── S…]
Codex 收到后重新校验官方摘要，按照本轮 Q5 的相同安装路径和版本检查标准处理。如果离线附件传输、工作区空间或者 SDK 安装仍然不满足条件，则保持 BLOCKED，不允许擅自绕过磁盘硬门。该方案属于三条线上路线失败后的备用交付安排，不是本轮已经完成的 SDK 下载或上传成果。
Q4 最终裁决：NO_BUNDLED_SDK_BY_DEFAULT／CONDITIONAL_SEPARATE_OFFLINE_SDK_FALLBACK。

## 第七章　Q5：Codex 确定执行路线

正式裁决：批准以下下载、校验、解压及版本验真流程，作为原接手任务书 §3 第2步中 Flutter SDK 部分的替代执行规范。
原 §3.3「任一步失败即停工」针对 Flutter 下载环节调整为：首选路线发生可恢复下载失败时，可以按本裁决限定次数重试，并依次切换到批准的备用路线。全部批准路线失败，或者触发完整性、架构、空间及版本硬门时，才正式登记 BLOCKED。其他工具链及安全门不变。

### 7.1 完整执行决策树

输入270/270核验＋环境重新预检；Linux x64 · 初始可用空间至少6 GiB；路线A：Google官方，最多2次完整下载尝试；可恢复失败 ↓；路线B：CFUG，最多2次完整下载尝试；可恢复失败 ↓；路线C：SJTUG，最多2次完整下载尝试；任一路线成功：HTTP 200＋curl exit 0；官方SHA校验；空间核验、解压；版本验真；三条路线失败：记录全部原始证据，BLOCKED，父线启动独立离线SDK补送。任何阶段发现官方摘要不符、平台不符、空间不足或版本不符，直接进入相应硬阻断，不继续尝试执行不可信文件。

### 7.2 第一步：重新核验工作环境

Codex 必须先按原任务书完成270/270输入完整性校验。随后执行：[Bash 代码块，页面视图中截断显示：uname -a uname -m nproc free -h df -h . df -B1 . whoami pwd]
架构检查：[Bash 代码块，页面视图中截断显示：test "$(uname -s)" = Linux test "$(uname -m)" = x86_64]
磁盘检查：[Bash 代码块，页面视图中截断显示：AVAILABLE=$(df -B1 --output=avail . | tail -1 | tr -d ' ') echo "AVAILABLE_BYTES=$AVAILABLE" test "$AVAILABLE" -…]
成功判据：输入完整性 270/270；操作系统 Linux；主机架构 x86_64；初始可用空间 ≥6,442,450,944 B；上述检查 退出码0。
本轮将原任务书6 GB的预检口径明确按较严格的6 GiB执行，消除单位歧义。该门适用于安装前预检，不意味着 SDK 安装后仍必须拥有6 GiB可用空间。第二轮历史空间通过这一标准，但下一轮必须重新实测，不得直接复用历史数字。

### 7.3 第二步：建立独立工具链目录

建议在已经完成验真的输入包根目录执行：[Bash 代码块，页面视图中截断显示：INPUT_ROOT="$(pwd -P)" TOOLCHAIN="$INPUT_ROOT/.qfr-toolchain" mkdir -p "$TOOLCHAIN/downloads" "$TOOLCH…]
目录用途：.qfr-toolchain/downloads — SDK 下载暂存；.qfr-toolchain/logs — 下载及安装证据；.qfr-toolchain/sdk — 实际工具链安装。
工具链目录不得写入 android-app/ 源码树。也不得在交付时把整个 SDK、缓存或下载残片当成安卓源码提交。

### 7.4 第三步：完整下载与自动切换脚本

以下脚本是本轮正式批准的执行参考正本。它不会构建 APK，不会运行 release 作业，不会修改产品版本、签名配置或安卓源码。父线可以直接将此段加入下一次 Codex 接手任务书。
[Bash 脚本代码块，页面视图中截断显示，开头为：#!/usr/bin/env bash set -Eeuo pipefail VERSION="3.47.8" DART_VERSION="3.13.7" REVISION="737ba8f885dc774b…]
脚本适用说明：必须从已经完成原输入核验的目录执行；脚本只删除自己创建的 SDK 下载临时文件，不清理其他项目文件；已存在 SDK 或完整下载文件时，不自动覆盖，须先核验其身份；不调用 flutter upgrade；不自动选择其他 Flutter 版本；不执行 sudo；不关闭证书校验；不修改安卓源文件；不运行 APK 构建。
本轮提供的是待 Codex 执行的参考脚本，尚未在其实际云工作区运行。其中1 GiB空间预留、单次30分钟下载上限及90秒低速退出属于本轮新增执行参数，并非实测环境容量或下载耗时。

### 7.5 第四步：下载失败时的固定处置

- HTTP 404／410 — 不重复请求相同不存在的对象，进入下一路线
- DNS失败、连接超时 — 当前路线最多尝试2次
- HTTP 429 — 有限等待后重试一次，仍失败则进入下一路线
- HTTP 5xx — 当前路线最多尝试2次
- curl 23／63 — 磁盘写入或下载大小限制异常，BLOCKED
- TLS证书验证失败 — BLOCKED，不允许关闭验证
- HTTP 401／403 — 核查访问限制，BLOCKED，不绕过明确限制
- SHA-256 不一致 — 立即BLOCKED，不解压
- 架构不一致 — 立即BLOCKED
- 解压空间不足 — 立即BLOCKED
- Flutter／Dart版本不符 — 立即BLOCKED
- 三条路线全部下载失败 — BLOCKED，进入独立离线SDK补送
- SDK正确下载、安装及版本核对完成 — FLUTTER_SDK_READY

三条路线最多进行6次完整下载尝试。不是无限循环重试，也不是出现一次普通网络超时就直接结束整个项目。若已经取得正确文件，但 Flutter 初始化阶段失败，应单独登记初始化失败原因，不应错误归类为 SDK 下载404。

### 7.6 第五步：加载实际 Flutter 路径

下载脚本成功后，在后续执行 shell 中运行：source .qfr-toolchain/flutter-env.sh
验证：[Bash 代码块，页面视图中截断显示：command -v flutter command -v dart printf 'FLUTTER=%s\n' "$FLUTTER" flutter --version dart --version]
版本必须满足：Flutter 3.47.8，channel stable，Framework revision 737ba8f...，Dart 3.13.7
上述是必须匹配的关键内容，不是本轮伪造的完整命令输出。Codex 必须保留实际完整输出，包括真实 Engine revision、DevTools 版本及其他环境信息。

### 7.7 第六步：核对 release_gate.sh 路径覆盖规则

03号件 L87～L90 已明确：/home/hatch/tools/flutter-3.47.8/bin/flutter
这是父线本机路径，不是 Codex 云工作区路径。因此，后续在原任务书允许的执行步骤中，应使用：export FLUTTER="$PWD/.qfr-toolchain/sdk/flutter/bin/flutter"
上式适用于仍处于输入包根目录时；已经加载 flutter-env.sh 的情况下直接保留其中的绝对路径即可。
验证：test -x "$FLUTTER" "$FLUTTER" --version
不允许修改 tools/release_gate.sh 内部的默认路径来掩盖环境差异。

### 7.8 Flutter 后续组件下载是否同步切换镜像？

本轮批准的备用镜像主要用于取得固定版本 SDK 压缩包。不批准因为 SDK 从镜像下载，就自动修改整个安卓项目的 Maven、Gradle、Pub 或 API 服务地址。
应分别处理：Flutter SDK — 本轮三条固定路线；Flutter 引擎及额外 artifacts — 单独记录实际来源和下载结果；Dart Pub依赖 — 保持原锁定依赖合同；Android SDK — 继续使用原任务书指定工具链；Gradle Wrapper及依赖 — 保持原构建合同；QFRemote业务API — 绝不修改。
如果需要切换 Pub 镜像、Flutter artifacts 镜像或 Android 依赖下载源，应明确相应范围及验证方式，不能借本轮 SDK 下载裁决自动改变全部依赖供应链。

### 7.9 第七步：Flutter 阶段完成后的衔接

当且仅当以下条件全部满足：下载退出码 0；最终 GET HTTP 200；官方 SHA-256 完全一致；解压 成功；Flutter 3.47.8 stable；Dart 3.13.7；Framework revision 完整提交一致；安装目录 可用；环境变量 实际路径正确；下载过程证据 完整保存，才允许登记：FLUTTER_SDK_READY
随后，由父线按照原接手任务书已有的合法执行范围安排 Temurin JDK 17、Android SDK 36及其余步骤。本次裁决仅解决 Flutter 下载路线，不新增安卓构建、测试、源码修改、合入或发布授权。原接手任务书中的其他授权是否生效，继续按照各自既有条件执行。
Q5 最终裁决：APPROVE_DETERMINISTIC_SDK_DOWNLOAD_AND_VERIFICATION_ROUTE。

## 第八章　Codex 下次交付的证据要求

### 8.1 必须保存的原始日志

[Plain text 代码块，页面视图中截断显示：.qfr-toolchain/logs/ ├── route-summary.log ├── A_OFFICIAL-1.headers ├── A_OFFICIAL-1.result ├── A_OF…]
仅登记真实产生的文件。如果路线 A 已经成功，路线 B、C 应登记为 NOT_RUN，而不是为了补齐目录人为生成虚假下载日志。

### 8.2 SDK 专项验收清单

Flutter SDK 执行核对表，0/12：
当前输入包270/270核验通过；Linux x86_64架构实测通过；初始磁盘空间不少于6 GiB；使用本轮批准的固定下载地址；完整GET HTTP 200且curl退出码0；官方SHA-256完全一致；SDK解压成功；Flutter 3.47.8 stable实测一致；Dart 3.13.7实测一致；Framework revision完全一致。（其余两项复选框在页面视图的截断处，未能逐字取回；清单总数为 12 项。）

## 第九章　原接手任务书的正式补正范围

### 9.1 原任务书 §3 第2步的正式替换文本

§3.2 Flutter SDK 下载（以本裁决 Q5 替代）；§3.3 停工规则（Flutter 下载环节调整，以本裁决 Q5 §7.5 为准）。

### 9.2 原任务书 §3.3 停工规则的正式调整

原 §3.3「任一步失败即停工」针对 Flutter 下载环节调整为：首选路线发生可恢复下载失败时，可以按本裁决限定次数重试，并依次切换到批准的备用路线。全部批准路线失败，或者触发完整性、架构、空间及版本硬门时，才正式登记 BLOCKED。其他工具链及安全门不变。

### 9.3 原任务书其他条款

其他条款保持不变。

## 第十章　可直接交给 Codex 的专项补充令

[本章为页面内嵌的画布文档，标题：QFRemote 安卓接手任务书 · Flutter 下载路线补充令，全文如下：]
QFRemote 安卓接手任务书 · Flutter 下载路线补充令
（本令为 QFR-300-ANDROID-FLUTTER-ROUTE-20261211-001 的可执行附件；与原接手任务书 QFR-300-ANDROID-TAKEOVER-20261210-001 共同执行；冲突处以本令为准。）
1 总则
1.1 本令只解决 Flutter SDK 下载路线，不改变产品版本、签名配置、安卓源码、构建、测试、合入或发布授权。
1.2 Codex 不得自行选择 Flutter 版本，不得使用 beta／dev／main，不得修改 tools/release_gate.sh 的默认路径来掩盖环境差异。
1.3 下载失败不等于项目失败；按本令的固定路线与次数处理，全部失败才登记 BLOCKED。
2 固定版本
Flutter 3.47.8 stable；Dart 3.13.7；Framework revision 737ba8f885dc774b53b442759999a312c9461e4e
3 下载路线（固定顺序）
A. Google 官方存储（首选）
https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz
B. CFUG 镜像（备用一）
https://storage.flutter-io.cn/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz
C. SJTUG 镜像（备用二）
https://mirror.sjtu.edu.cn/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz
每条路线最多 2 次完整下载尝试；三条路线合计最多 6 次。
4 校验
官方 SHA-256（任何来源均适用）：
baf7dcc5a3dbba60fe863bf493a6cf203195621f7786eaa5a1bba02cd0d87dd2
校验通过才可解压；不一致立即 BLOCKED，不解压、不执行、不替换摘要、不关闭 TLS 验证。
5 环境预检
Linux x86_64；初始可用空间 ≥ 6,442,450,944 B（6 GiB）；输入完整性 270/270。预检失败即 BLOCKED。
6 完成标准
FLUTTER_SDK_READY 当且仅当：下载退出码 0；最终 GET HTTP 200；官方 SHA-256 完全一致；解压成功；Flutter 3.47.8 stable；Dart 3.13.7；Framework revision 完整提交一致；安装目录可用；环境变量实际路径正确；下载过程证据完整保存。
7 离线备用
三条线上路线全部失败后，由父线单独补送同一官方 SDK 压缩包及校验文件，不重新封装安卓输入包；仍不满足条件则保持 BLOCKED。

## 第十一章　机器可读正式裁决登记

[YAML 代码块，页面视图中仅显示开头并截断：ruling_id: QFR-300-ANDROID-FLUTTER-ROUTE-20261211-001 ruling_date: "2026-12-11" authority: GPT …（其余字段在页面视图中被截断，未能逐字取回）]

## 第十二章　最终正式裁决令

**第一令：**确认 Flutter 3.47.8 真实存在，原任务书 SDK 下载地址路径错误。
**第二令：**原错误地址中的 flutter/ 应改为 releases/；正确官方地址为 https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz。
**第三令：**官方 SDK 压缩包 SHA-256 固定为 baf7dcc5a3dbba60fe863bf493a6cf203195621f7786eaa5a1bba02cd0d87dd2，任何来源均须校验一致。
**第四令：**继续锁定 Flutter 3.47.8 stable／Dart 3.13.7，不升级、不降级、不使用 beta／dev／main。
**第五令：**批准三条固定顺序下载路线：Google 官方存储、CFUG 镜像、SJTUG 镜像；每条路线最多2次完整下载尝试，合计最多6次。
**第六令：**不批准 GitHub 克隆 Flutter SDK 作为下载路线。
**第七令：**下一次输入包默认不携带离线 Flutter SDK；三条线上路线全部失败后，才启动独立离线 SDK 补送。
**第八令：**批准本裁决 Q5 的下载、校验、解压及版本验真流程，作为原任务书 §3 第2步 Flutter SDK 部分的替代执行规范。
**第九令：**原 §3.3「任一步失败即停工」仅针对 Flutter 下载环节调整为限定重试与路线切换；其他工具链及安全门不变。
**第十令：**仅当全部完成条件满足时，才允许登记 FLUTTER_SDK_READY。
**第十一令：**本次裁决仅解决 Flutter 下载路线，不新增安卓构建、测试、源码修改、合入或发布授权；REL 保持 0/5，3.0.0 发版保持 NO-GO。
**第十二令：**父线按本裁决补正原任务书，将正确官方地址、固定 SHA-256 和 Q5 执行脚本交给 Codex，继续 Flutter SDK 安装验真。

## 正式签发

Flutter 3.47.8；Dart 3.13.7；下载专项 APPROVED；REL 0/5；3.0.0 发版 NO-GO。
裁决登记号：QFR-300-ANDROID-FLUTTER-ROUTE-20261211-001
裁决方：GPT
裁决日期：2026-12-11
裁决状态：ISSUED
下载路线：APPROVED_WITH_CONDITIONS
本轮已经核验全部六件送审材料，并直接取得 Flutter 官方发布 JSON，确认原版本真实存在、正确下载路径、完整框架提交、官方 SHA-256 及最新 stable 版本。
尚未实际下载完整 SDK 二进制文件，也未在 Codex 云工作区运行下载脚本；镜像实时可达性、SDK 实际大小和安装后的剩余空间仍须执行线实测。第二轮历史交付 ZIP 的内层未验部分继续保留原证据限制。
父线不需要重新向站长询问选择哪一个 Flutter 版本或下载路线。按本裁决补正原任务书，将正确官方地址、固定 SHA-256 和 Q5 执行脚本交给 Codex，即可在限定范围内继续 Flutter SDK 安装验真。
——QFRemote 3.0 安卓 Flutter 下载路线正式裁决书全文结束——

---

## 交互选项记录（父线注记）

取回时页面内回复周围存在以下交互元素，均未点击（2026-12-11 12:35 JST 取回时登记）：

- 回复通用操作：Copy、Feedback、Read aloud、Share、More actions。
- 回复内嵌按钮：「复制正确下载地址」「复制官方 SHA-256」「复制地址」（路线 A/B/C 各一）；代码块上的「Copy code」按钮。
- 引用弹窗：「Google Cloud Storage」「Flutter Documentation」。
- §6.2 三个滑杆（SDK 大小模型）：未动，模型数值为页面假设值（压缩包 1.00 GiB、解压 2.50 GiB），不是实测。
- §8.2 清单十二个复选框（0/12）：验收复选框，按规矩不点。
- 内嵌画布文档「QFRemote 安卓接手任务书 · Flutter 下载路线补充令」及「Start writing」文本框：画布正文已按第十章全文取回；文本框未碰。
- 截断代码块（§4.4、§5.2–5.4、§5.6、§7.2、§7.3、§7.4、§8.1、§6.4、第十一章）全文与 §8.2 后两项待补取，补取后追加进本档并登记。


---

## 补充核验记录（第二轮独立取回：检查任务浏览器轮次，2026-12-11 12:13–13:07 JST）

本节为检查任务 gpt-check-flutter-route-20261211 当轮浏览器任务的独立核验与交互点开记录。正文以父线 12:32–12:35 JST 直接取回的版本为准；本节只补充交互点开结果与核验，不改动上文。

- 页面状态：已登录（账号「清风」，Plus）。对话打开后先遇临时限制「A temporary limit is preventing this chat from loading. Try again later.」，经 17 次刷新（其间点过 2 次页面内 Try again、1 次侧栏重进、两次 60 秒/120 秒等待）后恢复。末尾用户消息分隔符「Today 10:51 AM」（与 11:51 JST 对应，页面时区 UTC+8），附 android-flutter-route-materials.zip（21,584 B）。GPT 回复已完整生成：无停止按钮、输入框为空待命，以「——QFRemote 3.0 安卓 Flutter 下载路线正式裁决书全文结束——」收尾。登记号 QFR-300-ANDROID-FLUTTER-ROUTE-20261211-001 在标题下方、第十一章 YAML、正式签发区三处一致出现。本轮未登录、无验证码、无停止操作，全程未发送任何新消息。
- 检查期间 12:33–12:47 曾多次出现「site_in_use」（另一浏览器会话占用 chatgpt.com），滚动与点击被间歇打断，经等待后恢复，未影响最终结果。

### 交互选项逐个点开结果

1. 「Worked for 2m 5s」（思考摘要，已展开）：「我先核验 ZIP 内的任务书与下载失败证据，再比较各路线的可行性、工具链可信度和实施边界，给出明确的路线裁决。」步骤：Verified ZIP archive contents and integrity；Inspected Flutter route materials and read takeover instructions；Planned archive setup and finalized download verification safeguards；Searched the web。
2. 「Analysis paused」（已展开）：内含一段 Python 代码（读取 /mnt/data/android-flutter-route-materials.zip，逐件核验字节数、LF 行数、SHA-256，打印 ZIP 完整 SHA-256，列出 MANIFEST 登记的 6 件材料），另有若干已折叠的「Analyzed」步骤未逐个展开。
3. 引用「Google Cloud Storage +1」（§3.1）：新标签页打开 https://storage.googleapis.com/flutter_infra_release/releases/releases_linux.json，官方 Linux 发布 JSON，current_release.stable 为 3.50.3（hash 493b58a7f990b9f69491a0116208c713946ece77），首条为 3.50.3，Dart 3.14.3，2026-12-10T23:52:27，sha256 2e33e549e2dc61593bad95296ca55da2bae072c2d84e9c010d80a982037364ce，与裁决 §3.4 一致。
4. 引用「Google Cloud Storage」（§3.2）：同样打开上述 releases_linux.json。
5. 引用「Google Cloud Storage」（§3.4）：同样打开上述 releases_linux.json。
6. 引用「Flutter Documentation」（§5.1）：新标签页打开 https://docs.flutter.dev/community/china《Using Flutter in China》，页面确认 CFUG（storage.flutter-io.cn）、SJTUG（mirror.sjtu.edu.cn）及 TUNA 均为官方文档列出的已知可信社区镜像，并提示 Flutter 团队不保证镜像长期可用。
7. 引用「Flutter Documentation」（§5.3）：同样打开上述《Using Flutter in China》文档。
8. 引用「Flutter Documentation」（§5.4）：同样打开上述《Using Flutter in China》文档。
9. 「复制正确下载地址」（§3.1）：点击后无跳转、无提示，静默复制正确官方地址到剪贴板。
10. 「复制官方 SHA-256」（§3.2）：点击后无跳转、无提示，静默复制官方 SHA-256。
11. 「复制地址」（§5.2 路线 A）：点击后无跳转、无提示，静默复制。
12. 「复制地址」（§5.3 路线 B）：点击后无跳转、无提示，静默复制。
13. 「复制地址」（§5.4 路线 C）：点击后无跳转、无提示，静默复制。
14. 回复末尾「</>」图标：点击后打开「Analysis」分析弹窗（显示思考过程），已用右上角关闭按钮关闭；即该图标为「查看分析」入口，与回复操作行的 View analysis 功能一致。
15. 回复操作行「Copy」按钮：点击后无跳转、无提示，静默复制整条裁决回复。
16. §6.2 空间估算滑块（未拖动、仅记录当前值）：初始可用空间 7.41 GiB；SDK 压缩包大小（假设）0.95 GiB；SDK 解压大小（假设）2.50 GiB；直接下载并解压剩余 3.96 GiB；外层输入包＋SDK 压缩包＋解压剩余 3.01 GiB。未拖动滑块，以避免改动页面显示的模型数值。
17. §8.2 十二项验收复选框：按任务要求未点击，全部保持未勾选（0/12）。
18. 未点击项：正文中的超链接（错误地址、正确地址、三条路线地址、Flutter 官方 Linux 发布清单）未直接点击（点击会离开对话或触发 .tar.xz 下载；其目标地址已通过引用弹窗验证）；回复操作行的 Feedback（会提交评价）、Read aloud（朗读）、Share（会打开分享，可能生成分享链接）、More actions 未点击。

### 与父线存档正文的读数差异（诚实登记，存档正文为准）

- §6.2 滑块读数：本轮滑块控件当前值显示压缩包 0.95 GiB、直接下载并解压剩余 3.96 GiB、外层＋SDK＋解压剩余 3.01 GiB；而父线存档正文记为压缩包 1.00 GiB、剩余 3.91 GiB／2.91 GiB。两者各自内部自洽（7.41 − 1.00 − 2.50 ＝ 3.91；7.41 − 0.95 − 2.50 ＝ 3.96），差异疑似正文数字与滑块控件默认值不同源；模型数值均为假设值、非实测，不影响裁决结论。
- 第十二章令数：本轮页面文本视图按 256 KB 截断，第十二章可见文本只列出六令；父线存档记有十二令。本节不改动存档正文的十二令。
- 第九章、第十章前半部分、第十一章 YAML 完整长行、§8.2 清单后两项标签：本轮同样受 256 KB 页面文本截断所限，未能逐字核对每一行；父线存档版本已含第十章画布全文与第九章补正条目，以父线版本为准。


---

## 第二轮补取记录（浏览器补取任务，2026-12-11 12:37–13:49 JST，运行时实测 1 小时 12 分）

本节为浏览器补取任务（cloud 1）回传的全部 10 项截断内容逐字记录。本轮无临时限制、无发消息、无点停止、无点验收复选框、画布「Start writing」未碰；四处复制按钮均点过（各显示 Copied，剪贴板内容浏览器工具无法直接读回，下文复制地址以按钮旁显示文本为准）；§6.2 三个滑杆逐个点过并恢复原值（最终 7.41／1.00／2.50 GiB，剩余 3.91／2.91 GiB，与父线存档正文一致，上一轮的 0.95 GiB 读数系滑杆被滚动误触所致，现已纠正）；两个引用均在新标签页打开并核对（官方 Linux 发布 JSON 首条 stable 3.50.3；《Using Flutter in China》列出 CFUG／SJTUG／TUNA）；§8.2 十二项已全部逐字核对（第 11、12 项见下文 ITEM 10）。

### 对第一轮存档的订正（以本轮为准）

- 第十二章令数：**14 令，不是 12 令**；第一轮记录的第 9–12 令有误，正确 14 令如下（第 1–3、6–14 令本轮在屏核实，第 4–5 令沿用此前记录）：
  1. 确认 Flutter 3.47.8 真实存在；下载失败的关键原因是 SDK 地址错写 `flutter/` 对象路径，正确路径为 `releases/`。
  2. 保持 Flutter 3.47.8 stable／Dart 3.13.7；不升级、不降级；不改原安卓工具链基线。
  3. 正式采纳官方 Framework revision `737ba8f885dc774b53b442759999a312c9461e4e` 与官方 SDK SHA-256 作为固定验收身份。
  4. 正式采纳固定下载顺序：Google 官方存储—CFUG—SJTUG。
  5. 每条下载路线最多 2 次尝试，合计不超过 6 次；404 不重复请求同一不存在对象；安全或完整性异常直接停工。
  6. 每次 SDK 下载必须校验官方 SHA-256；不许关闭证书校验、不接受来源不明 SDK、不任意替换摘要。
  7. 下一安卓输入包默认不带离线 SDK；保持原安卓输入不变。
  8. 三条路线全部下载失败后，批准父线按独立工具链附件方案另行准备离线 SDK，Codex 再校验并安装。
  9. 安装前磁盘硬门明确为 6 GiB；解压前另行检查实际解压展开大小与必需空间预留；硬装禁止。
  10. 使用独立工具链目录与实际 FLUTTER 环境变量覆盖；不改 release_gate.sh 里的原默认路径。
  11. Codex 须在 REPORT 第三章记录实际 SDK 来源、HTTP 状态码、退出码、字节数、SHA-256、安装位置与版本文本。
  12. 不得以本次下载路线调整改动 QFRemote 3.0.0+30000、包名、依赖基线、业务规则或签名配置。
  13. 本轮只批准 Flutter SDK 下载与安装验真路线；不新增安卓构建、测试、源码修改、合入、生产部署或发布授权。
  14. REL 0/5、3.0.0 NO-GO、冻结 RC、线上 2.4.4 均不变。
- 第十三章「最终裁决结算」存在于第十二章之后（第一轮未记）：摘要卡——安卓 Flutter 下载路线／路线正式批准；Q1 地址或版本错误→地址错误，版本存在；Q2 是否换版本→不换；Q3 镜像路线→批准固定三路线；Q4 离线 SDK 随包→默认不带；Q5 执行命令→已制定；材料完整性核验 6/6；裁决问题 5/5（此前局部遮挡视图误作 0/5）；SDK 实际安装验收 0/12；新 APK 0；Flutter 3.47.8；Dart 3.13.7；下载专项 APPROVED；REL 0/5；3.0.0 发版 NO-GO。「正式签发」区：登记号 QFR-300-ANDROID-FLUTTER-ROUTE-20261211-001，GPT，2026-12-11，ISSUED，APPROVED_WITH_CONDITIONS；并说明完整 SDK 二进制未实际下载、脚本未在 Codex 工作区运行；镜像实时可达性、SDK 实际大小与安装后剩余空间仍须执行线实测；第二轮历史交付 ZIP 内层未验部分继续保留原证据限制。

### ITEM 1 — §7.4 完整下载切换 Bash 脚本（逐字取回，首行 `#!/usr/bin/env bash`，末行 `echo "NO_APK_BUILD_EXECUTED"`）

```bash
#!/usr/bin/env bash
set -Eeuo pipefail

VERSION="3.47.8"
DART_VERSION="3.13.7"
REVISION="737ba8f885dc774b53b442759999a312c9461e4e"

EXPECTED_SHA="baf7dcc5a3dbba60fe863bf493a6cf203195621f7786eaa5a1bba02cd0d87dd2"

MIN_INITIAL_BYTES=6442450944
SAFETY_RESERVE_BYTES=1073741824

ROOT="$(pwd -P)"
TOOL="$ROOT/.qfr-toolchain"
DOWNLOAD="$TOOL/downloads"
LOGS="$TOOL/logs"
SDK="$TOOL/sdk"

NAME="flutter_linux_${VERSION}-stable.tar.xz"

mkdir -p "$DOWNLOAD" "$LOGS" "$SDK"

exec > >(tee -a "$LOGS/route-summary.log") 2>&1

blocked() {
  echo "RESULT=BLOCKED_$1"
  exit 1
}

available_bytes() {
  df -B1 --output=avail "$TOOL" |
    tail -1 | tr -d ' '
}

echo "=== ENVIRONMENT ==="
uname -a
uname -m
nproc
free -h
df -h "$TOOL"

[[ "$(uname -s)" == "Linux"]] ||
  blocked UNSUPPORTED_OS

[[ "$(uname -m)" == "x86_64"]] ||
  blocked UNSUPPORTED_ARCH

for cmd in curl sha256sum tar xz python3 git timeout; do
  command -v "$cmd" >/dev/null ||
    blocked "MISSING_COMMAND_${cmd}"
done

AVAILABLE="$(available_bytes)"
echo "INITIAL_AVAILABLE_BYTES=$AVAILABLE"

(( AVAILABLE >= MIN_INITIAL_BYTES)) ||
  blocked DISK_BELOW_6GIB

# Never overwrite an existing SDK.
[[! -e "$SDK/flutter"]] ||
  blocked EXISTING_SDK_REQUIRES_VERIFICATION

URLS=(
  "https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/$NAME"
  "https://storage.flutter-io.cn/flutter_infra_release/releases/stable/linux/$NAME"
  "https://mirror.sjtu.edu.cn/flutter_infra_release/releases/stable/linux/$NAME"
)

ROUTES=("A_OFFICIAL" "B_CFUG" "C_SJTUG")

PART="$DOWNLOAD/$NAME.part"
ARCHIVE="$DOWNLOAD/$NAME"

SUCCESS=0
SOURCE_URL=""

[[! -e "$ARCHIVE"]] ||
  blocked EXISTING_ARCHIVE_REQUIRES_VERIFICATION

for i in "${!URLS[@]}"; do
  URL="${URLS[$i]}"
  ROUTE="${ROUTES[$i]}"

  for ATTEMPT in 1 2; do
    echo "=== $ROUTE ATTEMPT $ATTEMPT ==="
    echo "URL=$URL"

    # Only remove this workflow's own partial file.
    rm -f -- "$PART"

    AVAILABLE="$(available_bytes)"
    LIMIT=$((AVAILABLE - SAFETY_RESERVE_BYTES))

    (( LIMIT > 0)) ||
      blocked DISK_INSUFFICIENT_FOR_DOWNLOAD

    RC=0

    curl \
      --fail \
      --location \
      --silent \
      --show-error \
      --connect-timeout 20 \
      --max-time 1800 \
      --speed-limit 1024 \
      --speed-time 90 \
      --max-filesize "$LIMIT" \
      --dump-header \
      "$LOGS/${ROUTE}-${ATTEMPT}.headers" \
      --output "$PART" \
      --write-out \
      'http_code=%{http_code}\nsize_download=%{size_download}\nurl_effective=%{url_effective}\n' \
      "$URL" \
      > "$LOGS/${ROUTE}-${ATTEMPT}.result" \
      2> "$LOGS/${ROUTE}-${ATTEMPT}.stderr" \
      || RC=$?

    echo "CURL_EXIT=$RC"
    cat "$LOGS/${ROUTE}-${ATTEMPT}.result"
    cat "$LOGS/${ROUTE}-${ATTEMPT}.stderr"

    HTTP="$(sed -n \
      's/^http_code=//p' \
      "$LOGS/${ROUTE}-${ATTEMPT}.result")"

    if [[ "$RC" == 0 &&
      "$HTTP" == 200 &&
      -s "$PART"]]; then

      echo "DOWNLOADED_BYTES=$(stat -c %s "$PART")"

      ACTUAL_SHA="$(sha256sum "$PART" | awk '{print $1}')"

      echo "EXPECTED_SHA256=$EXPECTED_SHA"
      echo "ACTUAL_SHA256=$ACTUAL_SHA"

      if [[ "$ACTUAL_SHA"!= "$EXPECTED_SHA"]]; then
        rm -f -- "$PART"
        blocked SDK_SHA256_MISMATCH
      fi

      mv -- "$PART" "$ARCHIVE"

      SOURCE_URL="$URL"
      SUCCESS=1

      echo "DOWNLOAD_ROUTE=$ROUTE"
      echo "DOWNLOAD_VERIFIED=PASS"
      break 2
    fi

    rm -f -- "$PART"

    # Local write or size failures are hard blockers.
    if [[ "$RC" == 23 || "$RC" == 63]]; then
      blocked DOWNLOAD_STORAGE_FAILURE
    fi

    # Do not bypass TLS certificate failures.
    if [[ "$RC" == 60 || "$RC" == 51]]; then
      blocked TLS_VERIFICATION_FAILURE
    fi

    # Repeating a missing object is not useful.
    if [[ "$HTTP" == 404 || "$HTTP" == 410]]; then
      echo "OBJECT_NOT_FOUND_NEXT_ROUTE"
      break
    fi

    # An explicit policy restriction is not a retry target.
    if [[ "$HTTP" == 401 || "$HTTP" == 403]]; then
      blocked ACCESS_POLICY_OR_AUTHENTICATION
    fi

    if [[ "$ATTEMPT" == 1]]; then
      sleep 5
    fi
  done
done

[[ "$SUCCESS" == 1]] ||
  blocked ALL_APPROVED_DOWNLOAD_ROUTES_FAILED

echo "SOURCE_URL=$SOURCE_URL"
echo "ARCHIVE_BYTES=$(stat -c %s "$ARCHIVE")"

printf '%s %s\n' "$EXPECTED_SHA" "$ARCHIVE" \
  | sha256sum -c - \
  || blocked FINAL_ARCHIVE_HASH_CHECK

echo "=== EXTRACTION SPACE CHECK ==="

xz --robot --list "$ARCHIVE" \
  | tee "$LOGS/xz-list.log"

UNCOMPRESSED_BYTES="$(awk \
  '$1=="totals"{print $5}' \
  "$LOGS/xz-list.log")"

[[ "$UNCOMPRESSED_BYTES" =~ ^[0-9]+$]] ||
  blocked UNCOMPRESSED_SIZE_UNKNOWN

AVAILABLE="$(available_bytes)"

echo "ARCHIVE_UNCOMPRESSED_BYTES=$UNCOMPRESSED_BYTES"
echo "AVAILABLE_BEFORE_EXTRACTION=$AVAILABLE"

(( AVAILABLE >= UNCOMPRESSED_BYTES + SAFETY_RESERVE_BYTES)) ||
  blocked INSUFFICIENT_EXTRACTION_SPACE

echo "=== EXTRACT SDK ==="

tar -xJf "$ARCHIVE" \
  --no-same-owner \
  --no-same-permissions \
  -C "$SDK" \
  || blocked SDK_EXTRACTION_FAILED

FLUTTER="$SDK/flutter/bin/flutter"
DART="$SDK/flutter/bin/dart"

[[ -x "$FLUTTER"]] ||
  blocked FLUTTER_EXECUTABLE_MISSING

# Record identity before removing the verified archive.
printf '%s %s\n' "$EXPECTED_SHA" "$NAME" \
  > "$LOGS/sdk-archive.sha256"

echo "$SOURCE_URL" > "$LOGS/sdk-source-url.txt"
stat -c %s "$ARCHIVE" > "$LOGS/sdk-archive-bytes.txt"

# Reclaim temporary space after successful extraction.
rm -f -- "$ARCHIVE"

export PATH="$SDK/flutter/bin:$PATH"
export FLUTTER

echo "=== VERSION VERIFICATION ==="

ACTUAL_REVISION="$(git -C "$SDK/flutter" rev-parse HEAD)"

echo "ACTUAL_FRAMEWORK_REVISION=$ACTUAL_REVISION"

[[ "$ACTUAL_REVISION" == "$REVISION"]] ||
  blocked FRAMEWORK_REVISION_MISMATCH

timeout 300 "$FLUTTER" --version \
  | tee "$LOGS/flutter-version.log" \
  || blocked FLUTTER_VERSION_COMMAND_FAILED

timeout 300 "$FLUTTER" --version --machine \
  > "$LOGS/flutter-version.json" \
  || blocked FLUTTER_MACHINE_VERSION_FAILED

python3 - "$LOGS/flutter-version.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
  data = json.load(f)

expected = {
  "frameworkVersion": "3.47.8",
  "channel": "stable",
  "dartSdkVersion": "3.13.7",
  "frameworkRevision":
    "737ba8f885dc774b53b442759999a312c9461e4e"
}

for key, wanted in expected.items():
  actual = data.get(key)
  print(f"{key}: {actual}")

  if actual!= wanted:
    raise SystemExit(
      f"VERSION MISMATCH {key}: "
      f"{actual!r}!= {wanted!r}"
)

print("FLUTTER_VERSION_VERIFICATION=PASS")
PY

timeout 120 "$DART" --version 2>&1 \
  | tee "$LOGS/dart-version.log" \
  || blocked DART_VERSION_COMMAND_FAILED

echo "FLUTTER_EXECUTABLE=$FLUTTER"
du -sh "$SDK/flutter"
df -h "$TOOL"

printf 'export PATH=%q:"$PATH"\n' \
  "$SDK/flutter/bin" > "$TOOL/flutter-env.sh"

printf 'export FLUTTER=%q\n' \
  "$FLUTTER" >> "$TOOL/flutter-env.sh"

echo "RESULT=FLUTTER_SDK_READY"
echo "ENV_FILE=$TOOL/flutter-env.sh"
echo "NO_APK_BUILD_EXECUTED"
```

注记：脚本只含 `available_bytes()` 一个函数（定义在 `blocked()` 之后），无 `log()` 与 `initial_space_bytes()` 函数；`--write-out` 格式串为一行逻辑行；`printf '%s %s\n'` 两处 `%s` 之间为两个空格；`printf 'export PATH=%q:"$PATH"\n'` 行在生成的 env 文件里保留字面 `"$PATH"`。

### ITEM 2 — §5.2／§5.3／§5.4 curl --head 探测（三条路线同一 8 行体，仅 URL 不同）

```
curl --head --location \
  --connect-timeout 20 \
  --max-time 60 \
  --silent --show-error \
  --write-out '\nHTTP=%{http_code}\n' \
  "<route URL>"

echo "CURL_EXIT=$?"
```

- 路线 A：`https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz`
- 路线 B：`https://storage.flutter-io.cn/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz`
- 路线 C：`https://mirror.sjtu.edu.cn/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz`

### ITEM 3 — §5.6 printf SHA-256 校验（格式串两个 `%s` 之间为两个空格）

```
printf '%s %s\n' \
  'baf7dcc5a3dbba60fe863bf493a6cf203195621f7786eaa5a1bba02cd0d87dd2' \
  'flutter_linux_3.47.8-stable.tar.xz' \
  | sha256sum -c -
```

前置命令：`sha256sum flutter_linux_3.47.8-stable.tar.xz`。预期通过输出：`flutter_linux_3.47.8-stable.tar.xz: OK`。

### ITEM 4 — §7.2 环境检查

- 第 1 块（“随后执行：”）：`uname -a`、`uname -m`、`nproc`、`free -h`、`df -h.`、`df -B1.`、`whoami`、`pwd`。
- 第 2 块（“架构检查：”）：`test "$(uname -s)" = Linux`、`test "$(uname -m)" = x86_64`。
- 第 3 块（“磁盘检查：”）：`AVAILABLE=$(df -B1 --output=avail. | tail -1 | tr -d ' ')`、`echo "AVAILABLE_BYTES=$AVAILABLE"`、`test "$AVAILABLE" -ge 6442450944`。

### ITEM 5 — §7.3 工具链目录搭建

```
INPUT_ROOT="$(pwd -P)"

TOOLCHAIN="$INPUT_ROOT/.qfr-toolchain"

mkdir -p \
  "$TOOLCHAIN/downloads" \
  "$TOOLCHAIN/logs" \
  "$TOOLCHAIN/sdk"
```

### ITEM 6 — §8.1 日志树

```
.qfr-toolchain/logs/
    ├── route-summary.log
    ├── A_OFFICIAL-1.headers
    ├── A_OFFICIAL-1.result
    ├── A_OFFICIAL-1.stderr
    ├──...
    ├── sdk-source-url.txt
    ├── sdk-archive-bytes.txt
    ├── sdk-archive.sha256
    ├── xz-list.log
    ├── flutter-version.log
    ├── flutter-version.json
    └── dart-version.log
```

（`├──...` 行为块内原文。）

### ITEM 7 — §6.4 离线补送结构

```
ANDROID-FLUTTER-SDK-SUPPLEMENT/
├── flutter_linux_3.47.8-stable.tar.xz
├── SDK-MANIFEST.sha256
├── SDK-DOWNLOAD-REPORT.md
└── SDK-ROUTE-RULING.md
```

### ITEM 8 — §4.4 REPORT YAML 块

```yaml
flutter_toolchain:
  required_version: "3.47.8"
  required_channel: stable
  required_dart_version: "3.13.7"
  required_architecture: linux-x64
  expected_framework_revision: "737ba8f885dc774b53b442759999a312c9461e4e"

  source_url: "<实际成功下载地址>"
  http_status: "<实测状态码>"
  curl_exit_code: "<实测退出码>"
  archive_bytes: "<实测字节数>"

  expected_sha256: "baf7dcc5a3dbba60fe863bf493a6cf203195621f7786eaa5a1bba02cd0d87dd2"
  actual_sha256: "<实测摘要>"

  flutter_version_output: "<命令实际输出>"
  dart_version_output: "<命令实际输出>"
  installation_path: "<实际安装路径>"

  version_changed: false
```

块下注记：“以上带尖括号的字段是待执行线实测填写的字段，不是本轮运行成绩。”

### ITEM 9 — 第十一章 YAML 登记（全文，末行 `release.status: NO_GO`）

```yaml
ruling_id: QFR-300-ANDROID-FLUTTER-ROUTE-20261211-001
ruling_date: "2026-12-11"
authority: GPT
ruling_status: ISSUED
decision: APPROVED_WITH_CONDITIONS
parent_task:
  id: QFR-300-ANDROID-TAKEOVER-20261210-001
  source_commit: d0a08ed3a70fccd26eb278b50bace4c266a77e1f
scope:
  questions: [Q1, Q2, Q3, Q4, Q5]
  flutter_download_route: APPROVED
  new_android_build_authorization: NOT_GRANTED
  new_android_test_authorization: NOT_GRANTED
  source_modification_authorization: NOT_GRANTED
evidence:
  zip_name: android-flutter-route-materials.zip
  zip_bytes: 21584
  zip_sha256: a5e2b1ffc2e653626f2fcdd07cbef3263c51ccc90154d00e3424e10ad8598e52
  zip_members: 7
  registered_materials: 6
  verified_materials: 6
  bytes_check: PASS
  lf_count_check: PASS
  sha256_check: PASS
  crc: PASS
historical_delivery_2_inner_verification:
  directly_verified_manifest_entries: 2
  consistency_note_entries: 1
  unverified_entries: 16
  total_entries: 19
  original_zip_directly_received: false
  original_temporary_files_available: false
historical_blockers:
  first_attempt:
    available_bytes: 313929728
    decision: BLOCKED_VALID
    reason: INSUFFICIENT_DISK
  second_attempt:
    available_bytes: 7954886656
    disk_gate: PASS
    reported_http_status: 404
    reported_curl_exit: 22
    decision: BLOCKED_VALID
    reason: INCORRECT_SDK_DOWNLOAD_PATH
Q1:
  decision: URL_PATH_ERROR_CONFIRMED
  erroneous_path_component: "flutter/"
  correct_path_component: "releases/"
  official_metadata_url: "https://storage.googleapis.com/flutter_infra_release/releases/releases_linux.json"
  official_metadata_retrieved: true
  flutter_release:
    version: "3.47.8"
    channel: stable
    dart_version: "3.13.7"
    architecture: x64
    release_date_utc: "2026-10-23T19:02:25.384067Z"
    framework_revision: "737ba8f885dc774b53b442759999a312c9461e4e"
    archive: flutter_linux_3.47.8-stable.tar.xz
    sha256: baf7dcc5a3dbba60fe863bf493a6cf203195621f7786eaa5a1bba02cd0d87dd2
  latest_stable_observed:
    version: "3.50.3"
    dart_version: "3.14.3"
    release_date_utc: "2026-12-10T23:52:27.277765Z"
Q2:
  decision: RETAIN_EXISTING_TOOLCHAIN
  flutter: "3.47.8"
  dart: "3.13.7"
  java_distribution: Temurin
  java_major: 17
  android_sdk: 36
  android_build_tools: "36.0.0"
  gradle_wrapper: "8.14.3"
  upgrade: NOT_AUTHORIZED
  downgrade: NOT_AUTHORIZED
  pubspec_lock: RETAIN_EXISTING
  report_section: 3
  product:
    version_name: "3.0.0"
    version_code: 30000
    application_id: com.qfremote.android
    version_change: PROHIBITED
Q3:
  decision: APPROVE_ORDERED_DOWNLOAD_ROUTES
  routes:
    - id: A
      provider: GOOGLE_OFFICIAL
      priority: 1
      url: "https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz"
    - id: B
      provider: CFUG
      priority: 2
      url: "https://storage.flutter-io.cn/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz"
    - id: C
      provider: SJTUG
      priority: 3
      url: "https://mirror.sjtu.edu.cn/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz"
  maximum_attempts_per_route: 2
  maximum_total_download_attempts: 6
  official_sha256_required: true
  alternate_mirror_sha256_override: PROHIBITED
  tls_verification_bypass: PROHIBITED
  access_policy_bypass: PROHIBITED
  github_repository_clone: NOT_APPROVED
  full_binary_download_by_ruling_authority: NOT_EXECUTED
  codex_workspace_route_availability: NOT_VERIFIED
Q4:
  decision: NO_BUNDLED_SDK_BY_DEFAULT
  original_input_zip: PRESERVE
  sdk_bundle_in_original_input_zip: false
  conditional_offline_fallback:
    trigger: ALL_APPROVED_DOWNLOAD_ROUTES_FAILED
    acquisition_owner: PARENT_LINE
    verified_original_linux_sdk_archive: REQUIRED
    separate_sdk_attachment: REQUIRED
    official_sha256_check: REQUIRED
    codex_reverification: REQUIRED
    disk_gate: REQUIRED
Q5:
  decision: APPROVE_DETERMINISTIC_EXECUTION_ROUTE
  preflight:
    input_manifest: "270/270"
    operating_system: Linux
    architecture: x86_64
    minimum_initial_available_bytes: 6442450944
  download:
    http_success_required: 200
    curl_success_exit_code: 0
    connect_timeout_seconds: 20
    maximum_attempt_duration_seconds: 1800
    minimum_transfer_speed_bytes_per_second: 1024
    low_speed_timeout_seconds: 90
    retry_delay_seconds: 5
  extraction:
    separate_toolchain_directory: REQUIRED
    uncompressed_size_inspection: REQUIRED
    safety_reserve_bytes: 1073741824
    existing_sdk_overwrite: PROHIBITED
    verified_archive_cleanup: AFTER_SUCCESSFUL_EXTRACTION
  verification:
    flutter_version: "3.47.8"
    dart_version: "3.13.7"
    channel: stable
    framework_revision: "737ba8f885dc774b53b442759999a312c9461e4e"
  environment:
    path: ADD_INSTALLED_FLUTTER_BIN
    FLUTTER: ACTUAL_ABSOLUTE_EXECUTABLE_PATH
    release_gate_script_default_modification: PROHIBITED
  success_state: FLUTTER_SDK_READY
  current_execution_state: NOT_EXECUTED
  block_on:
    - INPUT_MANIFEST_MISMATCH
    - UNSUPPORTED_OS
    - UNSUPPORTED_ARCH
    - INSUFFICIENT_DISK
    - TLS_VERIFICATION_FAILURE
    - ACCESS_POLICY_OR_AUTHENTICATION
    - SDK_SHA256_MISMATCH
    - ALL_APPROVED_DOWNLOAD_ROUTES_FAILED
    - SDK_EXTRACTION_FAILED
    - TOOLCHAIN_VERSION_MISMATCH
    - FRAMEWORK_REVISION_MISMATCH
  evidence:
    raw_download_logs: REQUIRED
    actual_archive_bytes: REQUIRED
    actual_sha256: REQUIRED
    actual_flutter_version_output: REQUIRED
    actual_dart_version_output: REQUIRED
    actual_installation_path: REQUIRED
  acceptance:
    download_route_decision: APPROVED
    sdk_execution_checks_passed: 0
    sdk_execution_checks_total: 12
    sdk_execution: NOT_EXECUTED
    new_apk: NOT_PRODUCED_BY_THIS_RULING
  authorization:
    sdk_download_route: APPROVED
    sdk_installation_under_defined_conditions: APPROVED
    new_source_modification: NOT_GRANTED
    new_apk_build: NOT_GRANTED
    new_android_tests: NOT_GRANTED
    release_apk_build: PROHIBITED
    release_signing: NOT_GRANTED
    keystore_creation: PROHIBITED
    key_properties_creation: PROHIBITED
    old_apk_as_new_delivery: PROHIBITED
    git_commit: NOT_GRANTED
    git_push: NOT_GRANTED
    merge: NOT_GRANTED
    staging: NOT_GRANTED
    production_deployment: NOT_GRANTED
  release:
    online_version: "2.4.4"
    product_target_version: "3.0.0"
    frozen_rc: UNCHANGED
    REL: "0/5"
    status: NO_GO
```

### ITEM 10 — §8.2 核对表十二项（本轮逐字核对，表头「Flutter SDK 执行核对表 0/12」；「复制当前核对表」按钮未点）

1. 当前输入包 270/270 核验通过；2. Linux x86_64 架构实测通过；3. 初始磁盘空间不少于 6 GiB；4. 使用本轮批准的固定下载地址；5. 完整 GET HTTP 200 且 curl 退出码 0；6. 官方 SHA-256 完全一致；7. SDK 解压成功；8. Flutter 3.47.8 stable 实测一致；9. Dart 3.13.7 实测一致；10. Framework revision 完全一致；11. PATH 与 FLUTTER 路径正确；12. 未修改产品源码、版本或签名配置。

### 复制按钮四处（均点过，各显示 Copied）

- 「复制正确下载地址」（§3.1）：`https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz`
- 「复制官方 SHA-256」（§3.2）：`baf7dcc5a3dbba60fe863bf493a6cf203195621f7786eaa5a1bba02cd0d87dd2`
- 「复制地址」路线 A（§5.2）：同官方地址；路线 B（§5.3）：`https://storage.flutter-io.cn/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz`；路线 C（§5.4）：`https://mirror.sjtu.edu.cn/flutter_infra_release/releases/stable/linux/flutter_linux_3.47.8-stable.tar.xz`
- 诚实注记：浏览器工具无法读取系统剪贴板，上文复制文本以各按钮旁显示文本为准；代码块上的「Copy code」点过后显示 Copied，其剪贴板内容同样无法直接读回，本节代码文本以页面截图与放大裁剪读到的文本为准。

——第二轮补取记录结束——
