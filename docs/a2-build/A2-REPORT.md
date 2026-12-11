# A2｜安卓未签名 APK 构建记录（PARTIAL；未产出 APK）

登记号 QFR-300-A2-APK-BUILD-20261212-001。基底 origin/3.0 固定 d0a08ed3a70fccd26eb278b50bace4c266a77e1f，新分支 ci/android-apk-build。原件未改，不签批准。

## 一、SDK 状态
A1 已交 PARTIAL。A2 在独立 Linux x86_64 目录全新安装一次；官方 Flutter 3.47.8（1,581,444,364 B，框架 737ba8f885dc774b53b442759999a312c9461e4e）、Temurin 17.0.21.1+2（193,630,735 B）、cmdline-tools 12.0（153,607,504 B）归档实算 SHA-256 均与第三次报告一致。依次为：
- baf7dcc5a3dbba60fe863bf493a6cf203195621f7786eaa5a1bba02cd0d87dd2
- 0b0ac5eab6db6abaec68c9913bcddb31321e5da411c45073d520d9c125e6f7b4
- 2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258

指定 Temurin 原始信任库经继承代理读取 Google 官方仓库清单时退出 1：SSLHandshakeException / PKIX path building failed。按 A1 D04、D06 安全检查失败即结束此次安装。只读 sdkmanager --list_installed 实测退出 0，输出无包记录。platform-tools 37.0.3、platforms;android-36 修订 2、build-tools;36.0.0 各项均未装、未核二进制 SHA，不以历史官方清单替代实测。K1 未达成。

## 二、构建记录
见 install.log、flutter.log、jdk.log、cli.log、checks.log、temurin-tls.log。TLS 探针源文件 Check.java 随附（以指定 Temurin 运行）；未读取任何凭据。缺 SDK，Gradle / Flutter APK 构建 NOT_RUN，无构建退出码。既有 Android CI dev 目标构建的是调试签名 APK，不是未签名构建，且 push 过滤不含本新分支；不动既有流水线、不调正式签名任务。

## 三、APK 身份
无新 APK；文件名、实物字节、SHA-256、包内包名与版本、签名块检查均不适用。源码声明 com.qfremote.android、3.0.0+30000，不充当实物提取值。K2 未达成。

## 四、模拟器验证
无 APK；环境 PATH 中无 emulator，也无 /dev/kvm。未安装、未启动、无截屏。K3 仅按环境限制如实登记，不代表安装通过。

## 五、自行决定登记
1. 核对固定 HEAD，从新 checkout 建指定候选分支；实数 android-app 203 个跟踪文件。保持业务树与签名策略原样。
2. 按父线准许全新安装一次；官方来源、原定版本与校验，不以系统 Java 顶替。下载归档只保留身份日志，不进入交付。
3. TLS 失败停在源清单预检，不改信任库、不导入 CA、不关闭校验、不转镜像、不另行重试。此证据只解释本次 Java 请求，不能反推历史源清单故障根因。
4. 不使用默认 debug 签名 APK 或既有 APK 替代，不降低 release 签名门槛。若后续另获可信构建环境，应单独安排真正未签名变体及签名块检查。
5. 只提交记录，不合入、不部署、不发版，不接触生产、签名凭据、冻结 RC 或主分支。

## 六、未完成／未验证
SDK 三件安装和 APK 构建未完成；APK 哈希、未签名检查、模拟器与真机安装、正式签名全部未验证。K4 本次候选只增证据文档、文本日志与只读探针，不含 keystore 或密码文件。综判 PARTIAL，不具备 Android APK 交付验收条件，不得列入 X2 阶段 GO。3.0.0 NO-GO，REL 0/5。
