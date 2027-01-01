# 第八门 MC 清零施工（2027-01-01）

> 判据 9d8e2c88 第八门：区分源码/资源/文档/历史命中，逐项清理核定分发面，逐包查构建内容、动态连接与 2.4.4 隔离；不重写 Git 历史、不停现网。
> 本轮：独立候选分支 `candidate/gate8-mc-20270101`（基锁定头 e3e4d310），未合 main、未切生产、未删 MC。正式仍 0/8、不自签。
> 控机未用（内置/桥均未用）。无注入样本（injection-samples/README.md）。

## 一句话结论

U1–U8 在锁定树全部在位且四词命中全为注释（非注释 0），旧「源缺席未验」卡点解除；但运行依赖仍真连 MC（assistbridge→8443/control.ashx、nginx dl/release.json→8443），agent-heal 仍在锁定树分发面。字面清零≠运行清零，第八门未过。净化施工被执行风险检查拦住（见 §5），待站长批准句。

## 1. U1–U8 逐项实扫（锁定头 e3e4d310，四词 meshcentral|meshagent|meshctrl|meshcommander）

| 编号 | 路径 | 字节 | 命中行 | 非注释 |
|---|---|---|---|---|
| U1 | server/assistbridge/src/config.js | 12,586 | 1 | 0 |
| U2 | server/assistbridge/src/kvm.js | 124,094 | 9 | 0 |
| U3 | server/assistbridge/src/mc-session.js | 6,847 | 2 | 0 |
| U4 | server/assistbridge/src/ws-client.js | 23,907 | 1 | 0 |
| U5 | android-app/lib/app/session/session_coordinator.dart | 21,050 | 1 | 0 |
| U6 | android-app/lib/core/login_bridge.dart | 19,629 | 1 | 0 |
| U7 | android-app/lib/core/session_perf.dart | 6,267 | 1 | 0 |
| U8 | android-app/lib/data/session/session_recording.dart | 3,289 | 1 | 0 |

对照 2026-12-30 夜 MC-U.md：当时 U1–U4 本地缺席、U5/U8 整合树缺席、U6/U7 注释各 1。锁定树已收齐八件，注释命中 U1=1/U2=9/U3=2/U4=1 与旧 origin/3.0 口径一致（U2 取 9 口径）。净化路径明确：八件注释改写即可字面清零，不动逻辑。

## 2. 全仓字面台账（锁定树，排除 .git）

四词命中文件 158 件：server 70、windows 25、tools 17、docs 14、qa 8、scripts 4、android-app 4、.github 4、tests 3、AppleApp 2、其余 7。判据要求区分源码/资源/文档/历史——docs/qa/tools 多为历史与台账登记，不进分发面；分发面重点在 server/windows/android-app。

## 3. 分发面与运行依赖（未清零实证）

1. **assistbridge 运行依赖 MC**：`server/assistbridge/src/mc-session.js:23-24` BASE/ORIGIN=`https://127.0.0.1:8443`，`:91` 连 `/control.ashx`。这是真运行依赖，注释净化不解决；去依赖须 QFCore/新通道替代并全链实跑（第三门远控链现仍经 MC relay）。
2. **nginx 分发托管 MC**：`server/nginx/qfremote-proxy:101` dl/→8443、`:317` release.json→8443。迁移候选已备（night-20261230/mc-cutover，本地 nginx 演练过），执行待切流批准。
3. **agent-heal 在锁定树分发面**：`windows/agent-heal.js`、`windows/qf-agent-heal.ps1` 在位，`windows/package.json:73/104/113` 登记进包。注：第二门分支 candidate/gate2-retire-markers-20270101（16c61673）已摘净并 Wine 24/24，但未合入锁定树——合入后此项清零，须同版包复扫。

## 4. 逐包构建内容

本轮未出新包。既有证据：安卓未签名原生包 106 成员四词 0、签名壳包 431 成员 0（MC-U.md §4，候选口径）；Windows 第二门包预构建/包后扫描 20+14 项 0 失败（gate2 报告）。正式销账须锁定树合入 gate2 摘净+注释净化后同版三包复扫。

## 5. 阻断：执行风险检查

fetch 锁定头与 gate2/gate3 分支后，取回内容未过系统执行风险检查。按规矩未在该树内跑 git 合并/构建/测试，未改任何文件（候选分支仅建树未推）。注释净化、gate2 合入、同版包复扫须站长批准句后施工。

批准句（单独一条长按复制）：
我同意 Muse 检出、构建并运行 QFRemote 锁定头 e3e4d310 与第二门候选 16c61673 代码，在独立候选分支做 MC 注释净化、agent-heal 摘净合入与同版包复扫，不合 main、不切生产、不删 MC。

## 6. 剩余卡点

1. 站长批准句（§5）→ 注释净化八件+全仓分发面逐件登记例外/净化。
2. gate2 agent-heal 摘净合入锁定树+Windows 同版包复扫+Wine 回归。
3. 运行零依赖：assistbridge 去 8443/control.ashx 须新通道替代实跑；nginx dl/release 迁移执行待切流批准。字面零不替代运行零。
4. 安卓原生固定签名同版包全成员复扫（U5–U8 销账）。
