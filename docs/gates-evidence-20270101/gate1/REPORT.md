# 第一门最小补证 APK 真实链（2026-12-31 / 2027-01-01）

正式仍 **0/8**，不自签。未发布、未部署生产、未合 main、未碰生产证书/密钥。
通道：未用控机（CI 模拟器，内置/桥均未用）。无注入样本。

## 结论：APK 界面登录隔离栈全链 PASS

分支 `ci/gate1-apkchain-20261231` 头 `3cf368f263392647edac609f8c3e5afcaf3283b4`
run `53018521025` success，APK SHA-256
`a8c7810a13c9bda14eed322fba5d3ca9539c98bdcef1328b0fe3d1833f8358ce`
versionCode 30001 / 3.0.0，同证书 a3fde275…f141f，v2 签名验过。
（每轮 CI 生成新隔离 key/CA，SHA 逐轮不同，绑定以 run 内登记为准。）
代码基 e3e4d310，仅 native trust defines 改 CI 隔离值，origin 仍
https://app.qfremote.top（模拟器 hosts 指向 CI 隔离栈）。

TLS 信任（标准自动化测试做法，双路）：
1. 模拟器系统信任库：-writable-system + adb remount + 重启后把本轮
   隔离 CA 直推 /system/etc/security/cacerts（Dart HttpClient 读此目录），
   并把 APEX cacerts+CA 副本 bind 进 zygote 命名空间两处 cacerts 路径；
   app 进程命名空间内两处均可见（app-namespace.txt rc=0）。
2. 测试构建 networkSecurityConfig：仅 staged 隔离构建内嵌本轮 CA，
   只信任 app.qfremote.top（nsc-variant.txt 两哈希一致），不入仓、
   不进正式包。

ui-summary OVERALL PASS 逐项：
- ca-injected / clean-install / ca-in-app-namespace / gateway-marker-ok
- login-a-directory（A 登录进目录，暂无可查看设备，退出登录在）
- logout-a（回重新登录以查看设备）
- login-b-switch（B 换号登录进目录）
- offline-no-fake-login（iptables 断 443 后登录诚实失败，未假登录）
- online-recovery-login-a（恢复后 A 再登录进目录）
- no-crash（FATAL 0）
连续截图 01-08、UI dump、logcat-full 落盘本目录。

协议见证 witness.json 全过：A/B/C 真注册 200、垫片登录 C 200、
ext me 本人 200、原生 TLS 登录 C 200、目录 TLS 200（0 台）、
同票 http 目录 403、垫片登出后旧 cookie 401、旧原生票目录 401。
witness-post.json：UI 后 A/B 原生登录均 200。
ext.log native-tls-request：APK marker/login/identify/directory 均 200，
断网期间无 login POST。

## 本轮实证并修复的真缺陷（分支头含修复，APK 同头重出）

1. 登出不吊销原生票据会话（前轮）：destroySession 与垫片
   logout-revoke 均补 revokeAccount，旧票目录 200→401。
2. 原生登录弹窗使 Flutter 进 inactive，页面把 inactive 当切后台
   取消登录（真人也登不了）：inactive 仍算前台，只
   paused/hidden/detached 中断。
3. Android API34 无 Ed25519 KeyFactory（NoSuchAlgorithm），平台通道
   验票恒 false：改纯 Dart RFC8032 验签（复用 release_signature.dart
   向量锁定实现），files.txt 补入打包清单。
4. view_available=false（无只读画面 worker 的诚实状态）被客户端当
   登录失败：改为只要求 bool，登录/目录照常，画面仍诚实拒绝。

## 证据

本目录：witness.json、witness-post.json、ui-summary.txt、连续截图
01-08、UI dump、logcat-full、ca-inject/app-namespace/nsc-variant、
ext/mc/shim/register 日志、apk-sha256、apksigner、badging、marker.json。
CI run 53018521025 产物 gate1-apkchain-evidence。
