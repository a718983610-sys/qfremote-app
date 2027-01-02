# 第一门补证：同包正向设备归属见证（2027-01-02）

正式仍 **1/8（仅第七门过），第一门 HOLD**，不自签。未合 main、未部署
生产、未发布、未开注销开关。通道：未用控机（CI 模拟器，内置/桥均未用）。
无注入样本（evidence/injection-samples/ 为空）。

## 一行链

基 `b0e140cd6fa70420e804ca362baacc2c2821027e`（连续见证头）
→ 分支 `candidate/gate1-positive-ownership-20270102` 头
`305d17bd9bea0bf691927d7e9fa0d668bde7b371`（只改 CI 见证脚本/workflow，
产品代码零改动）
→ CI run `53237893654` success
→ APK SHA-256 `02b6951df54ea3714fffcd7590e07b8ae98af247d073aaf5cd74a57f4740984c`
（com.qfremote.android 3.0.0/30001，隔离 defines 同源重打、同证书
`a3fde275…f141f`，非正式包；与上一轮包同源不同 SHA，因隔离信任材料
每轮新生成，登记如上）

## 预置口径（如实）

A 名下预置 1 台设备：经 LEA 台账 `recordBinding` 写入（rebind 处理器
过可见性/归属校验后执行的同一台账写入），binding_epoch=1。
设备 id 只记 SHA-256 `43cc3e61…c528`，目录 id 截断 `qfd_f8ebb12d…dca3`，
显示名「QFRemote 设备 dca3」。经真实 MC 节点+rebind 创建绑定的证据在
gate3 real-chain walk，本轮不重跑、不冒充。账号只以 A/B 标签+用户名
SHA-256 引用（A `a90e64e9…5936`，B `63834603…aaf4`），无用户名/密码/
票据/cookie 原文（UI dump 入哈希链前已脱敏，日志上传前 scrub，本地
泄漏扫描零命中）。

## 判据与原始计数（全 PASS）

协议层（同隔离栈，witness.json）：
- A 原生目录 200，devices=1，id 与预置期望一致；A revalidate 自有设备 200。
- B 原生目录 200，devices=0（看不到 A 设备）。
- B 抢绑三路全拒：native revalidate A 设备 403 `NATIVE_ACCESS_DENIED`；
  LEA `devices/<id>/rebind` 403 `FORBIDDEN`；`self-bind/issue` 403
  `QFR_LEA_NOT_BOUND`。抢后 A 目录仍 devices=1，台账 A=1/B=0 未被抢走。
- C 原链不变：http 目录 403、垫片登出旧 cookie 401、旧原生票据 401。

UI 层（同一 APK、同一进程 pid=3044、8 检查点同安装戳，哈希链 66 条
链头 `cd303353…dbb8`，独立实时见证 25 事件，交叉核验 19/19 PASS，
本地下载产物独立复算同 PASS）：
- A 登录：正向显示「选择设备查看（只读）/当前显示 1 台/QFRemote 设备
  dca3」，无「暂无可查看设备」（02-a-after-login.png 目检一致）。
- A 登出：设备消失，回到「重新登录以查看设备」。
- B 登录：「暂无可查看设备」，无预置设备名、无「当前显示 1 台」
  （04-b-after-login.png 目检一致）。
- 离线登录 A：诚实失败「登录未完成」，无设备显示；独立见证 offline
  窗内 native-login POST=0。
- 同屏恢复后 A 重登：仍正向显示同一台预置设备。
- UI 后宿主复查：A 目录 1 台、B 目录 0 台。

## 残余（如实）

- UI 登出仍只本地 retire，logout 窗内无服务端原生票据吊销事件
  （witness-verify defect 登记；属另一条线，本线未碰登出吊销实现）。
- 预置绑定为台账直写口径（见上）；正式包/真机不在本线。
- 证据原件在 CI 产物 gate1-witness-evidence（run 53237893654）与本地
  `~/workspace/qfremote/gate1-positive-20270102/evidence/`；本目录
  index.json 登记 20 件关键原件字节数+SHA-256，可逐件复算。
