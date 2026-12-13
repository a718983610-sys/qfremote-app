# QFRemote 3.0 集成候选：工程入口

集成候选包含 Windows、Android、Web／服务端，以及 iPhone／iPad 工程。各端的源码入树、构建、安装、运行与独立验收分别核对，不互相替代。版本以 [version.json](version.json) 为源码基准，不以此文声明四端成品通过。

| 工作范围 | 源码入口 |
|---|---|
| Windows | [windows/](windows/) |
| Android | [android-app/](android-app/) |
| Web／服务端 | [server/](server/) |
| iPhone／iPad | [AppleApp/](AppleApp/)、[SwiftPackage/](SwiftPackage/) |
| 官网候选 | [website/official/](website/official/) |

## 当前设备绑定政策

- 普通会员：同一账号 **2 台电脑 + 2 台手机**。
- Pro：设备绑定 **不限台数**；不等于无限并发或无限资源配额。
- 这是验收应对齐的产品规则，不是现有各端、历史每钥逻辑或生产已正确执行的证明。联调需要同一候选和独立回执。相关隔离工程口径见 [K2 准备说明](qa/k2-prep/README.md)。

## 测试与发布纪律

保留历史回执，但不要把历史通过、模拟结果、可跳过测试或官网预览写成正式验收。正式发布仍使用既定门禁。密钥、签名材料、个人数据及生产配置留在仓库以外；不得提交凭据或复用测试凭据。

早期冻结 RC 的原说明保留在[历史档案](qa/archive/README-CODEX-3.0-baseline.md)，仅供源流追踪；其中三端范围、旧设备名额及当时的验收数字不是当前规则。
