# 第八门 MC 零化闭合轮（2027-01-01，站长批准后施工）

> 批准：站长 2027-01-01 15:25 CST 原句批准检出/构建/运行锁定头 e3e4d310 与第二门候选 16c61673，独立候选分支做 MC 注释净化、agent-heal 摘净合入、同版包逐成员复扫与动态连接实测；不合 main、不切生产、不删 MC、不部署。均遵守。
> 正式仍 0/8、不自签。控机未用（内置/桥均未用，无需切回）。无注入样本（injection-samples/ 既有说明）。

## 结果

- 分支 `candidate/gate8-mc-20270101` 头 `dfffd74a` 已推远端 = 锁定头 e3e4d310 快进合入第二门 retire 16c61673（agent-heal.js/qf-agent-heal.ps1 删除、LEA/隐私锁/syshelper 摘净）+ 本轮注释净化 15 文件 29 行（全注释行，node --check 全过）。
- U1–U8 八件四词（meshcentral|meshagent|meshctrl|meshcommander）注释命中全部改写为 legacy relay/agent，复扫 0；android-app/lib 全 110 件 0。
- 逐成员复扫（evidence/member-rescan-after-20270101.txt）：Windows payload 96 成员、安装器伴随 9 成员、Android lib 110 成员、assistbridge src 35 成员——四词与 agent-heal 标记全 0。净化前 payload 5 件、assistbridge 2 件注释命中已清（evidence/member-rescan-20270101.txt 为净化前）。
- 动态连接实测（evidence/dynamic-connection-20270101.txt）：运行时真拨 `https://127.0.0.1:8443/control.ashx` 与 `/meshrelay.ashx?...`；Windows devices.js 代码行 CONTROL_WS_PATH='/control.ashx'；nginx dl/release.json 仍 proxy 8443。**运行依赖未解除**，字面清零≠运行清零。
- 残余：assistbridge 去 8443/control.ashx+meshrelay 须 QFCore/新通道替代全链实跑；nginx 托管迁移待切流批准；同版三包 CI 重建后包内逐成员复扫（本轮为成员源文件级复扫，非 CI 包内解包）；真机未验。
