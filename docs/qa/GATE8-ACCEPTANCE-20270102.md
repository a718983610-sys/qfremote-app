# 第八门独立验收：原件逐项对应表与缺证清单（2027-01-02）

验收人独立核对，不重复 mock、不重做四件身份。正式 3/8（一、二、七门），
八门 HOLD，本文件不自称正式通过；不合 main、不切生产、不删 MC。
噜噜 16:24 复审口径：四外部成员身份已齐销缺口；隔离摘要区分原生与 mock；
零旧依赖只适用于观察范围。本验收只核已有原件对不对得上。

原件范围：
- 应用仓 `candidate/gate8-fullchain-20270102` 头 `8c091501`：
  `docs/qa/gate8-fullchain-identity-20270102.md`、
  `docs/qa/gate8-assistbridge-package-manifest-20270102.json`、
  `docs/qa/evidence/gate8-fullchain-20270102/`（52 件）。
- 本地 `~/workspace/qfremote/gate8-fullchain-20270102/`：
  `REPORT-kernel-20270102.md`、`kernel-bin/`（四二进制+SHA256SUMS）、
  `evidence-20270102-073430/`（与仓内 52 件逐件 diff 一致，验收人实测）。

## 一、逐项对应表

### A. 实际分发包摘要

| 项 | 登记值 | 验收复算 | 结论 |
|---|---|---|---|
| 仓内组件 | 40 件 / 802,770 B，逐件 path/size/sha256 在 manifest | 40 件逐件实测 size+SHA-256 与工作树文件全一致，0 不符；总字节 802,770 一致 | 对得上，销账 |
| packageDigest | `f8465b70…b4f9b2f` | 按登记算法（path 升序 `path\0sha256\0size\n`）独立复算一致 | 对得上，销账 |
| 确定性 tarball | SHA-256 `2fda910f…68799e`，仅仓内组件 | manifest 自注 external binaries not included；本地无该 tarball 实体可复算（find 无此文件） | 登记自洽但实体缺，见缺证 M1 |
| 四外部成员 | controller/account/server/agent PINNED，version 同头 91d6e5c、SHA+size 入 manifest，identityComplete=true | kernel-bin 四件实测 SHA+size 与 manifest 全一致；东京实跑 02-preflight-sha256.stdout 四件 SHA 与 manifest 全一致 | 对得上，销账（噜噜已销） |
| 整体分发包 | 无单一制品同时含 40 仓内件+4 外部件 | packageDigest 只覆盖仓内 40 件，tarball 只含仓内件，四二进制在仓外 kernel-bin | 对不上，见缺证 M1 |

### B. 运行成员（东京隔离 run 20270102-073430）

| 成员 | 原件证据 | 与分发包对应 | 结论 |
|---|---|---|---|
| qfcore-server | 01 版本同头 91d6e5c；02 SHA=dfefe578…；04 进程 127.0.0.1:19443 | manifest dfefe578… 一致 | 对得上 |
| qfcore-agent | 01 版本同头；02 SHA=5917bbff…；04 进程带 `--mock` | manifest 5917bbff… 一致；mock 明示 | 对得上（mock 限定） |
| qfcore-controller | 01 版本同头；02 SHA=bff6aee1…；08/10/11/12/13/14/15 各步 .meta 实跑命令 | manifest bff6aee1… 一致 | 对得上 |
| qfcore-account | 02 SHA=3bdd0e06…；05/06/07 token show/issue 实跑 | manifest 3bdd0e06… 一致；但 01 版本步只跑三件，account 的 --version 输出不在原件内，manifest 中 account version 无原件支撑 | SHA 对得上；version 缺原件，见 M2 |
| assistbridge（40 件仓内包本体，含 qfcore-channel.js 适配层） | 52 件原件中无 assistbridge/qfcore-channel/transport 任何记录（验收人 grep 0 命中）；各步均为 controller 直连 server | 分发包主体从未在该 run 中运行；适配层只有单测 11/11 登记，无业务链实跑原件 | 对不上，见缺证 M3（核心缺口） |
| 业务步 | list-devices/frames30/input 5事件 acked=7/file 1MiB SHA 一致/clipboard 往返/reconnect 37,675ms，各步 .meta rc=0、.stdout 在 | 证明 controller↔server↔mock agent 链通；frames 320x200 mock、input/clipboard mock、file native，SUMMARY 已区分 | 链内对得上；不证明 assistbridge 链与真桌面 |

### C. 观察范围（零旧依赖）

| 观察 | 原件 | 范围边界 | 结论 |
|---|---|---|---|
| ss pid 过滤 :8443=0、:19443=184 | SUMMARY zero-8443 节 | 仅隔离 pid 采样；SUMMARY 自注生产 8443 监听/连接整机存在、out of scope | 范围内对得上 |
| controller strace dial 8443=0、19443=341 | SUMMARY；各步 .meta strace 命令在，strace 原始文件不在 52 件内（只在东京 evidence 目录） | 只观察 controller 进程；server/agent 未 strace；assistbridge 未运行无从观察 | 计数无原件复核，见 M4 |
| nginx dl/release.json 透传 8443 | 本轮原件无此项记录 | 未迁移、未观察 | 缺证 M5 |
| 生产 transport | config.example.json transport=legacy（验收人实查）；登记明示生产仍 legacy | 切流未做，零旧依赖不适用于生产 | 如实登记，非证据 |

### D. 2.4.4 隔离记录

| 项 | 原件 | 结论 |
|---|---|---|
| 2.4.4 字面/版本记录 | identity 登记、REPORT-kernel、52 件原件、manifest 中 grep「2.4.4」0 命中 | 无记录，见缺证 M6 |
| 2.4.4 现网不受影响证明 | 无：无现网版本快照、无下载清单核对、无 2.4.4 客户端共存/回滚记录在本轮原件内 | 缺证 M6 |
| 隔离边界本身 | server 只绑 127.0.0.1:19443、隔离目录 /opt/qfcore-candidate-20261231/、生产 8443 明示 out of scope | 隔离方式对得上；但不等于 2.4.4 隔离已证 |

### E. CI 与失败保留

| 项 | 登记 | 结论 |
|---|---|---|
| 内核 CI | candidate/* 无 CI 运行，如实登记；本地 fmt/clippy/单测 4/4、29/29 | 无 CI 原件，登记诚实，见 M7 |
| 应用同头 CI | 三轮在头 675bae9f（桥回归绿、静态门红、Windows 红，后两红另线已修）；头 8c091501 本身无同头 CI 登记 | 证据头与 CI 头不一致，见 M7 |
| 过程失败 | 前三跑失败保留东京 evidence/20270102-071940、072747、072909，仓内只有成功跑 52 件 | 失败原件未入仓，见 M8 |

## 二、缺证清单（对不上明确缺哪一证）

- M1 整体分发包实体缺：无单一制品/摘要同时覆盖 40 仓内件+4 外部件；
  tarball 登记 SHA 但实体不在本地、且不含四二进制。补证：打一个含 44 件的
  确定性包并登记其 SHA，或登记组合摘要算法覆盖 externalComponents。
- M2 qfcore-account --version 原件缺：manifest 登记其 version，
  01-preflight-versions 只含 server/agent/controller 三件。
- M3 assistbridge 本体业务链实跑原件缺（核心）：52 件只证 controller 直连
  mock agent；分发包主体 qfcore-channel 适配层未在隔离链中运行，
  listDevices/connectFrames/input/clipboard/file 经适配层的成功原件为零。
  补证：以 manifest 同摘要包起 assistbridge（transport=qfcore）跑全链留原件。
- M4 strace 原始文件未入仓：零 8443 的 strace 计数只有 SUMMARY 转述，
  原始 strace/ss 采样文件不在 52 件内，验收人无法复核计数。
- M5 nginx 旧依赖未处置未观察：dl/release.json 透传 8443 无迁移/观察记录。
- M6 2.4.4 隔离记录全缺：本轮原件无 2.4.4 版本、现网不受影响、
  共存/回滚任何一证；只有隔离端口/目录方式记录。
- M7 同头 CI 缺：内核 candidate/* 无 CI；应用证据头 8c091501 无同头 CI，
  已有 CI 在 675bae9f。
- M8 失败跑原件未入仓：前三跑失败只在东京目录，仓内不可复核。

## 三、验收结论

销账项：仓内 40 件逐件摘要、packageDigest 复算、四外部成员 SHA/size
三处（manifest/kernel-bin/东京实跑）一致、隔离 run 各步 rc 与 stdout、
mock/native 区分如实、零 8443 在隔离 pid+controller 观察范围内成立。
未销账：M1–M8，其中 M3（assistbridge 本体未实跑）与 M6（2.4.4 隔离无记录）
是对应关系断点——现有原件证明的是内核四件直连 mock 链，
不是实际分发包自身业务链。八门继续 HOLD，正式 3/8，不自称通过。
