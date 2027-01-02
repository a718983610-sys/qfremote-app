# 八门重组包登记（46 件纯自足，2027-01-02）

结论：**原 44 件组合包不自足（缺两件 channel 模块，三跑原件全留）；
补入同源头两件重组为 46 件包后，东京隔离以 46 件包实体纯自足
同次复跑 HTTP 全链 21/21、零 8443**，不借包外任何模块。
mock agent 明示（见下），不自称正式通过，八门仍 HOLD 待复审；
分发覆盖报告口径正式仍 3/8（一、二、七）。
本登记只入独立候选分支 `candidate/gate8-repack-20270102`
（基 `a2a61bb1` HTTP 见证登记），未合 main、未切生产、未删 MC、
未碰用户电脑前台。无注入样本（本地 `injection-samples/` 空）。

证据原件（脱敏）在 `docs/qa/evidence/gate8-repack-20270102/`：
`package46/`（manifest + SHA 登记）、`evidence46/`（46 纯自足见证）、
`evidence44/`（44 不自足三跑）、`distribution-coverage/REPORT.md`
（分发覆盖报告原件，其登记状态段为当时记录）、
顶层 `SHA256SUMS.txt`（本目录逐件哈希，生成于入仓时）。

## 46 件包身份

- 包：`qfremote-assistbridge-gate8-46.tar.gz`，7,854,516 B，
  SHA256 `7337809284230c7adf0a16e96fa9fe8bf8f6bf7a5c85fe864143ae355bf6c9f1`
  （入仓前本地实测一致）。
- 组成 46 = 42 in-repo + 4 external-binary；原 44 件逐件不变
  （size+SHA 对原 manifest 44/44），新增两件取自同一源头
  `759d0fc9d48302aa03b30ccd13af6ef9f6256d1c`
  （`candidate/gate8-m3-wiring-20270102`）：
  `server/product-session/channel-open.cjs` 1,980 B
  SHA256 `befc3e99c6053c0f8205a8ca355ac7b698ccc79e37541cde5d13de73a32ab238`；
  `server/product-session/channel-choice.cjs` 2,589 B
  SHA256 `f483977e79eb0721239d0f9050dabe0a9b8b21223e78c74067b57fe72c67b5f5`。
- 确定性 tar：条目排序、mtime=0、uid/gid=0、uname/gname 空、
  gzip mtime=0 无文件名、PAX、in-repo 0644 / 二进制 0755；
  两遍构建 SHA 完全一致（manifest `twoPassSha256` 两值相同）；
  同一构建法复现原 44 件 tar SHA 精确一致
  （`ad7f5d288e65b396c013d0a40b22cf5f9c42e4439aae77b42b37e6566641526e`，
  manifest `replicate44Check.matchesOriginal44=true`），
  证明除新增两件外打包口径未变。
- 逐件清单：`evidence/gate8-repack-20270102/package46/PACKAGE-MANIFEST-46.json`
  （46 件 path/kind/size/sha256）；包 SHA/大小/件数/新增两件登记在
  同目录 `SHA256SUMS.txt`。
- **包实体 tar 不入仓**（7.85 MB 二进制），以 SHA 登记 + 本地路径
  为准：`~/workspace/qfremote/gate8-repack-20270102/package46/qfremote-assistbridge-gate8-46.tar.gz`；
  东京隔离副本在 `/opt/qfcore-gate8-repack46-20270102/`（包实体 +
  解包树恰 46 件）。凭 manifest 可确定性重建并核 SHA。

## 44 件不自足发现（三跑原件：`evidence44/`）

原 44 件包 `qfremote-assistbridge-gate8-44.tar.gz` 7,852,777 B，
SHA256 `ad7f5d288e65b396c013d0a40b22cf5f9c42e4439aae77b42b37e6566641526e`，
源头同 `759d0fc9`，东京解包逐件对 manifest 44/44 OK，但不自足：

1. 第一跑（包实体-only，`evidence44/logs-run1-entity-only/`、
   `run-console-run1-entity-only.log`）：桥起不来，
   `ai-fast-routes.js:17 Missing product-session/channel-open.cjs`，
   RUN_RC=6，0/21。该模块不在 44 件内。
2. 第二跑（只补 channel-open，`logs-run2-one-supplement/`）：桥仍
   起不来，`channel-open.cjs:13` require `./channel-choice.cjs`
   MODULE_NOT_FOUND，RUN_RC=6，0/21。ai-fast-routes 注释明言
   「Production ships the two channel modules inside the bridge
   bundle」——两件均不在 44 内。
3. 第三跑（补齐两件，`evidence44/logs/`、`results.json`）：
   21/21，driver_rc=0。补件取自同一源头
   `git show 759d0fc9:server/product-session/channel-{open,choice}.cjs`，
   原件存 `evidence44/supplement/product-session/`，preflight 与
   `PACKAGE-IDENTITY.txt` 均登记为包外补件。本见证不冒称纯 44 件自足。

注：更早 HTTP 见证的 src 布局下 `../../product-session` 恰解析到
东京 `/opt/product-session/`（2026-12-27 生产残留，两件哈希与源头
一致），故当时未暴露此缺件；包内布局无此巧合，缺件实锤。

## 46 件纯自足东京复跑（原件：`evidence46/`）

- 隔离目录 `/opt/qfcore-gate8-repack46-20270102/`（新建），回环
  only：qfcore `127.0.0.1:19451` UDP、bridge `127.0.0.1:18105`
  TCP+UDS；避生产 8443、现有隔离 19443（pid 1568704 全程未变）。
- 包实体传输后 SHA 与本地一致；解包逐件对 manifest **46/46 OK**，
  tar 成员 46，包树文件数 46 且与 manifest 路径集精确相等
  （`package_tree_exact_match=true got=46 want=46 extra=[] missing=[]`，
  `evidence46/logs/00-preflight.log`）。两件 channel 模块在包内
  原位 `package/server/product-session/`；**无 supplement 目录、
  无包外模块**，bridge 以 `env -u NODE_PATH` 启动。
- 运行成员同次（`evidence46/logs/03-bridge-probe.log` 进程命令行）：
  包内 `server/assistbridge/src/bridge.js`（transport=qfcore、
  controlEnabled=true）+ 包内 `kernel-bin/qfcore-{server,agent,controller,account}`
  （0.1.0-alpha commit `91d6e5c6…`，四件 SHA 与 manifest 一致）。
- 驱动复用 `http-driver.cjs` 未改（SHA256 `a1d552c6…`），纯 HTTP
  打真实路由。**mock 明示**：agent `--mock`、
  `platform=linux mock_mode=true`、capture/input/clipboard/audio/
  privacy_lock=mock-only（`evidence46/logs/agent.log`），snapshot
  `image=null`。证明 HTTP 入口→QfcoreChannel→qfcore 全链，
  不是真桌面采集/注入。
- 结果 `evidence46/results.json`：**PASS 21/21，fail 0**（逐项表见
  `evidence46/REPORT.md`）。偶发 QUIC CONNECTION_REFUSED 仍在
  （file-put 5 次尝试，驱动同请求 3s 退避上限 10 次，attempts 入
  证据）；bridge 如实回 502 不回退 legacy。
- 本地新签 provision 与 HTTP token 密钥只在东京 state/ 0600，
  未取回、明文不入证据；入仓前脱敏扫描无 token 明文/私钥
  （仅脚本内 `account_token=<redacted>` 占位行）。

## 零 8443（隔离链范围，`evidence46/logs/04-zero8443-residue.log`）

- ss 采样 481 行（只采 19451/18105/controller）：含 `:8443` **0**，
  含 `:19451` 97，含 `:18105` 384。
- strace 原件 `sin_port=htons(8443)` 全 **0**：driver 0、bridge 0
  （拨 19451 共 711，含 spawn 的 controller）、server 0、agent 0
  （拨 19451 共 622）。
- 生产 8443 LISTEN 与现有隔离 19443 pid 1568704 开跑前/后未变；
  零 8443 只对本隔离链成立，不证明生产已切流（未切、MC 未删）。
- SSH 客户端在 driver 跑完后 broken pipe，远端 trap cleanup 停链；
  `04` 计数为同次原始 ss/strace 文件的事后统计（log 首行明示），
  非重跑数；21/21 以 `logs/driver.stdout` 的
  `HTTP_DRIVER_SUMMARY pass=21/21` 与 `results.json` 为据，
  RUN_RC 未回传。

## 分发覆盖背景（原件：`distribution-coverage/REPORT.md`）

分发覆盖独立验收结论：此前没有一个包能同时对应「构建内容 +
运行见证 + 2.4.4 隔离」三类原件且为同一制品身份；44 件 tar 与
HTTP 见证运行头不一致是其中一项缺口。本 46 件重组 + 纯自足同次
复跑补的是 assistbridge 组合包这一项的「包身份 = 运行实体」对应；
其余缺口（Windows/Android 同包 2.4.4 隔离、Web 分发包身份、
nginx 8443 托管迁移、真桌面采集/注入等）不在本登记范围内，
仍按该报告逐包表待补，不因本登记关闭。

## 残留

- 东京：46 跑后 19451 无监听、18105 仅 TIME-WAIT、该目录链进程
  0；目录保留 46 包实体、解包树（恰 46 件）、logs、state/
  （密钥 0600 未取回）、share/inbox 1MiB、put/get 文件。
  44 三跑目录 `/opt/qfcore-gate8-repack-20270102/` 同样保留
  包实体、含补件解包树、三跑 logs、state/。
- 本地：`~/workspace/qfremote/gate8-repack-20270102/` 下
  `package46/`（tar 实体 + manifest + SHA256SUMS）、`package/`
  （44 tar）、`evidence46/`、`evidence44` 原名 `evidence/`、
  `stage46/`、`stage-runner/` 组装件、`injection-samples/`（空）。
- 生产未动：未合 main、未切生产、未删 MC、nginx 8443 透传未迁；
  八门正式结论待复审，本登记不自称通过。
