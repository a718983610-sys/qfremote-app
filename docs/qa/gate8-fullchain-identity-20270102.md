# 第八门全链补证登记（2027-01-02，候选分支 candidate/gate8-fullchain-20270102）

正式口径不变：正式 2/8，八门 HOLD。本文件是候选证据登记，不自称正式通过；
不合 main、不切生产、不删 MC、不部署，config 默认仍 legacy。

基线：candidate/gate8-qfcore-bridge-20270102 头
`0e291a0a607362d8fe110a676a0659c17277d7dc`。本分支在其上施工，
包组件摘要以内容寻址（见下），对应提交即包含本文件与 manifest 的提交。

## ① 实际分发包唯一身份（assistbridge）

- 机器可读清单：`docs/qa/gate8-assistbridge-package-manifest-20270102.json`
  （逐件 path/size/sha256 + 外部组件占位）。
- 生成/复算：`node server/assistbridge/tools/package-identity.cjs`
  （加 `--tar <out.tar.gz>` 同时产出确定性 tarball 并登记其 SHA-256）。
- 组件构成（仓内 40 件，802,770 B）：
  - 源码：`server/assistbridge/src/*.js`（36 件，含 `qfcore-channel.js`
    适配层与 `mc-session.js` 守卫）、`host/*.js`（2 件）、`poller/*.js`（1 件）；
  - 配置模板：`server/assistbridge/config.example.json`（1 件，
    transport 默认 legacy，qfcore 字段空置待运营填写）；
  - 测试不入分发包（`server/assistbridge/tests/` 排除）。
- 外部组件（不在本仓，占位登记，身份未完整）：
  `qfcore-controller`、`qfcore-account`、`qfcore-server`、`qfcore-agent`
  四个内核二进制的 version 与 SHA-256 须由内核线在打包时钉入 manifest
  的 `externalComponents`，在此之前 `identityComplete=false`，
  不得把本登记当作完整分发包身份。
- 摘要算法：packageDigest = SHA-256（对仓内组件按 path 升序拼接
  `"<path>\0<sha256-hex>\0<size>\n"` 的 UTF-8 字节串）。
- 本次登记值：
  - packageDigest：`f8465b7033560fc4138f28c0dc2965cc5a7e9d0d6ea16790479e47489b4f9b2f`
  - 确定性 tarball（仅仓内组件，sorted/uid0/gid0/mtime0/gzip -n，
    本地两次打包字节一致）：SHA-256
    `2fda910f5b0fd3815e700494384f4be19d3ed6a27e47ba6bcfb3417f1f68799e`
  - 构建方式：无编译步骤（Node 源码直发）；tarball 为上述确定性打包。

## ② 该包自身业务链无 MC 运行依赖（适配层 input 补齐）

适配层 `QfcoreChannel` 现覆盖 listDevices / connectFrames /
clipboardGet / clipboardSet / fileGet / filePut / **input**（本轮新增）。

input 契约（与内核线约定形状；内核侧 controller `input` 命令在补，
若其最终参数不同，以内核线登记为准并同步改本节）：

```
qfcore-controller input --device <id> --events '<JSON array>' \
    --server <host:port> (--test-keys | --provision-file <f> --server-cert-der <f>) [--account <a>]
```

事件对象（按序由宿主 agent 执行）：
`{type:'move',x,y}`、`{type:'click',button:'left|right|middle',x?,y?}`、
`{type:'wheel',dx,dy}`、`{type:'key',key,down?}`、`{type:'text',text}`。
未知类型/畸形字段在 spawn 前 fail-closed（`QFCORE_INPUT_INVALID`）；
超时/AbortSignal 贯穿 `_run`；controller 失败如实抛
`QFCORE_CONTROLLER_FAILED`，不回退 legacy。返回值
`{events, acked, line}`，`acked` 解析 controller 输出 `acked=<n>`，
无该字段时为 null（不冒充已确认）。

守卫不变：qfcore 模式下 mc-session 三入口（login/connectControl/
connectRelay）仍拒拨 legacy（`LEGACY_TRANSPORT_DISABLED`）。
测试：`node --test server/assistbridge/tests/qfcore-channel.test.cjs`
11/11（新增 5：input 契约与无 8443/control.ashx/meshrelay 字面、
校验 fail-closed 不 spawn、失败只抛不回退、Abort/超时、守卫仍拒）。

独立脱敏原件（该包自身成功业务链实跑记录）仍缺：须内核线 controller
`input` 落地后，在隔离环境以本包组件跑通
list-devices→connect→input→clip/file 全链并留脱敏原件，本轮未冒充。

## ③ 三类同头 CI

适用性核查（.github/workflows 全量触发条件）：多数 workflow 绑死专用
分支或路径。本分支可同头触发的三类如下（workflow_dispatch 指定本分支，
运行头与登记提交一致，运行号以 GitHub Actions 为准）：

1. 桥回归 `bridge-video-regressions.yml`（Video session regressions）；
2. 候选包静态门 `bot-ci-web-server-candidate.yml`
   （Bot CI - Web & Server Candidate Packages）；
3. Windows 集成 `windows-integration2.yml`（Windows integration2 test）。

不可触发、只登记原因：
- 离线源检查 `candidate-offline-source-checks.yml`：无 workflow_dispatch，
  push 只绑 `ci/laojiang-all-repo-20261213`（实测 dispatch 返回 422）；
  要在本分支跑须改 workflow 触发条件或由父线批准加分支，不在本轮范围。
- `design-tokens.yml`：不在默认分支，dispatch 返回 404。
- `release-check.yml`（Candidate verification）：含 Apple job，
  本轮 Apple 排除，不触发。
- `android-analyze-test.yml`（候选门）：push candidate/** 但 paths 限
  android-app/**，本轮未动安卓，不触发。

首轮运行（头 `6b3fe284`）结果登记：
- 桥回归 run 53249026150：browser/android job 成功，bridge job 失败——
  唯一失败测试为 bridge-deploy-set 期望清单漏基线新增的
  `qfcore-channel.js`（闭包实际含、期望未登记）；本轮已修期望清单与
  部署文档行，本地 12/12（含 qfcore-channel 11 项），新头重跑见下。
- 候选包静态门 run 53249029006：失败于静态门 known-residue ledger
  哈希不一致（windows/lea、privacy-lock、android-app 若干件），
  均为本轮未触碰文件的既有台账漂移，非本轮引入。
- Windows 集成 run 53249075460：windows 测试套件 PASS=76 FAIL=3
  SKIP=1（lock-v2-retirement、session-defense-a、test-mode-gates），
  均不在本轮改动范围。

第二轮同头运行（头 `5abb6f64`）：桥回归 run 53249498219 仍红——
mg09 隔离拷贝清单（test-mg09-rework3-strict 等三件）漏基线新增的
`qfcore-channel.js`，mc-session 引用落空（Cannot find module）；
本轮已补三件清单，本地 rework4 29/29。候选包静态门 run 53249501492、
Windows 集成 run 53249504469 结果同首轮（既有红，非本轮引入）。

第三轮同头运行（头 `675bae9f`，本登记提交仅改本文档、
包组件与 packageDigest 不变）：
- 桥回归 run 53250162916：**success**（bridge/browser/android 三 job 全绿）；
- 候选包静态门 run 53250165817：failure（同首轮 known-residue ledger
  既有漂移，windows/android 件，非本轮引入）；
- Windows 集成 run 53250168749：failure（同首轮 windows 套件 3 红，
  非本轮改动范围）。
红项不冒充绿；两类既有红的修复不在第八门本轮范围，登记待各自线处理。

## 内核全链补证（2027-01-02 15:34 CST，站长扩围批准后）

- 内核分支 `candidate/gate8-qfcore-fullchain-20270102` 头
  `91d6e5c6134d543f1afba09f782e3782a46bc5c0`（基线 3292830b，三提交：
  controller input 命令+QUIC keep-alive+account 入包、错误路径关会话、
  input AUTH_REQUIRED 有界重试）。CI push 只触发 feat/*，candidate/*
  推送无 CI 运行，如实登记不冒充；本地 fmt/clippy -D warnings 过，
  controller input 单测 4/4、transport 单测 29/29。
- 四二进制 release 同头 91d6e5c，version+SHA-256 已钉入 manifest
  externalComponents，identityComplete=true。产物在
  `~/workspace/qfremote/gate8-fullchain-20270102/kernel-bin/`。
- 15 秒掉线真因与修复：transport max_idle_timeout=15s 且无
  keep_alive_interval，静默 agent 每约 15 秒被掐断重连（东京隔离累计
  5,806 次）。修复 keep_alive_interval=idle/3（默认 5s PING）。
  东京隔离换新二进制后观察 78 秒 device_offline=0、registered=1。
- 东京隔离全链真跑 run 20270102-073430（mock agent，画面/键鼠/剪贴板
  mock-only、文件 native，明示不冒充真桌面）：重签令牌 PASS、登录
  list-devices PASS、画面 30 帧 PASS、input 5 逻辑事件 acked=7
  （click/key 展开 press+release 的逐事件回执）PASS、文件 1MiB
  put/get SHA 一致 PASS、剪贴板往返 PASS、断线重连 agent 不动
  37,675ms 回 online PASS、零 8443 PASS（ss pid 过滤 :8443=0 行、
  controller strace dial 8443=0、19443=341）。脱敏原件入
  `docs/qa/evidence/gate8-fullchain-20270102/`（52 件）。
- 过程失败如实保留：首跑脚本事件形状旧、文件远端路径语义错、
  DEVICE_BUSY 会话未关；次跑旧 server 残留占端口；三跑 input
  AUTH_REQUIRED 竞态、重连等待窗不足。逐项修复后四跑全过，
  前三跑证据在东京 evidence/20270102-071940、072747、072909。
- 未合 main、未切生产、未删 MC、未部署现网；生产 assistbridge
  transport 仍 legacy，切流/停旧 relay/删 MC 仍待另批。正式不自称通过。
