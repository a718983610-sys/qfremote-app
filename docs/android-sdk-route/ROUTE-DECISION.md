# 路线决定与续作规范

本文件摘自同包 REPORT.md 第5–6节，所有安装命令本轮均 NOT_RUN。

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
