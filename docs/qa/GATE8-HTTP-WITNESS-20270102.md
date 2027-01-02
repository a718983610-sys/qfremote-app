# 八门修后包同次见证（bridge.js HTTP 入口全链，东京隔离，2027-01-02）

结论：**修后头 `759d0fc9` 的 assistbridge 在东京隔离实际运行，
bridge.js HTTP 入口全链同次实跑 21/21，零 8443 成立**。
mock agent 明示（见下），不自称正式通过，八门仍 HOLD 待复审；
本见证只补「包身份/运行版本/入口/观察范围同次一致」这一项，
不倒算此前 275/275。未合 main、未切生产、未删 MC、
未碰用户电脑前台、未碰现有隔离 19443（pid 1568704 全程未变）
与生产 8443 监听。无注入样本（`injection-samples/` 空）。

## 对象与隔离口径（同次一致）

- 东京新隔离目录 `/opt/qfcore-gate8-http-20270102/`（新建），
  回环 only：qfcore server `127.0.0.1:19447` UDP、
  assistbridge `127.0.0.1:18101` TCP + UDS（避开生产 8443、
  现有隔离 19443、上轮 19445/18099）。
- 包身份：assistbridge src = `git archive 759d0fc9d48302aa03b30ccd13af6ef9f6256d1c
  server/assistbridge/src`（含接线修复 8119c662），逐件 SHA
  `src-SHA256SUMS.txt` 36 件，东京 preflight `sha256sum -c` 全 OK
  （`evidence/logs/00-preflight.log`，含 kernel-bin 4/4，
  合计 40 行 OK）；`SOURCE-HEAD.txt` 登记头/分支/接线提交。
- kernel-bin 同上轮四二进制（SHA256SUMS 4/4 OK，版本
  `0.1.0-alpha commit 91d6e5c6…`）。
- 入口：`bridge.js` 本体以 `transport=qfcore`
  （config + env 双写）+ `controlEnabled=true` 启动，
  驱动为纯 HTTP 客户端打 `127.0.0.1:18101` 真实路由，
  不直调 QfcoreChannel、不直调 controller CLI。
  bridge.js qfcore 引用 86 处、QfcoreChannel 4 处（preflight）。
- mock 明示：agent `--mock`，`platform=linux mock_mode=true`，
  capture/input/clipboard/audio/privacy_lock=mock-only，
  file_service=native（`evidence/logs/agent.log`）。
  证明的是 HTTP 入口→QfcoreChannel→qfcore 全链，不是真桌面；
  snapshot 只回帧计数摘要、`image=null`（适配层诚实形状）。
- 本地新签 provision（issuer seed/account key/token/HTTP token
  均在东京 state/ 0600，未取回；证据只含公开钉扎
  issuer_pubkey `696c9205…`、cert pin `a53f5e96…`、
  account pubkey `fa0f5ba3…`，kid `gate8-http-witness-1`；
  账号/设备/会话在证据中用标签 acct-1/dev-1/sess-1）。
  HTTP token 由 assistbridge 自身 TokenStore 签发
  （role=assistant、boundNodeId=dev-1），明文不入证据。
- 证书 `basicConstraints=critical,CA:FALSE`（上轮教训）；
  filePut 目标 `share/inbox` 预建。

## 四跑过程（原件全留）

1. 第一跑 13/21（`logs-run1/`）：mouse 三项过后 key 起全 502；
   驱动当时未记录 error/detail，无法定位；编排 cleanup 的
   `pkill -f` 疑似误杀脚本自身，counts 未落盘。
2. 第二跑 17/21（`logs-run2/`）：补 error/detail 后定位为
   controller `CONNECTION_REFUSED`（QUIC 层拒绝）；
   key/text/batch 已过，clipboard/file 被拒。
3. 探针（`probe.sh`/`probe-server.log`）：controller input
   连打 18 次仅第 13 次 CONNECTION_REFUSED、下一试即恢复——
   拒绝为偶发单次，非配额耗尽。第三跑加 800ms 步间间隔仍
   13/21（`logs-run3/`），证明单纯拉开间隔不解决问题。
4. 第四跑 21/21（`logs/`，正式见证跑）：驱动对
   `502 + CONNECTION_REFUSED` 同请求 3s 退避重试（上限 10 次，
   attempts 逐项入证据）；仅 file-put 用了 6 次尝试
   （5 次被拒后成功），其余 20 项均 1 次成功。
   另有一次 TIME-WAIT 误报端口占用中止
   （`logs-abort-timewait/`，preflight 已改只认 LISTEN）。

发现登记（供复审）：qfcore server 对快速连开的 controller
会话偶发 QUIC CONNECTION_REFUSED，退避重试可恢复；
bridge.js HTTP 层如实回 502 `qfcore-failed` +
`QFCORE_CONTROLLER_FAILED`，不回退 legacy。生产接线时
建议 channel 层内置同类退避（本见证未改代码，只在驱动重试）。

## 第四跑逐项（原始计数，`evidence/results.json`）

驱动 **PASS 21/21**，`driver_rc=0`，RUN_RC=0。

| # | 项 | HTTP | 结果 | attempts |
|---|---|---|---|---|
| 1 | GET /status（无 token） | 401 missing-token | PASS | 1 |
| 2 | GET /status | 200 transport=qfcore state=idle qfcore.configured=true server=127.0.0.1:19447 | PASS | 1 |
| 3 | GET /devices | 200 dev-1 online=true | PASS | 1 |
| 4 | POST /session/open {deviceId,frames:10} | 200 state=live frames 10/10 gaps=0 | PASS | 1 |
| 5 | GET /session/sess-1/status | 200 state=live counters 全 0 | PASS | 1 |
| 6 | GET /session/sess-1/snapshot?frames=10 | 200 framesDecoded=10 keyframes=1 gaps=0 image=null | PASS | 1 |
| 7 | POST mouse move | 200 events=1 acked=1 | PASS | 1 |
| 8 | POST mouse click | 200 events=1 acked=2 | PASS | 1 |
| 9 | POST mouse wheel | 200 events=1 acked=1 | PASS | 1 |
| 10 | POST key {key:Enter} | 200 events=1 acked=2 | PASS | 1 |
| 11 | POST key {char:a} | 200 events=1 acked=1 | PASS | 1 |
| 12 | POST text | 200 events=1 acked=1 | PASS | 1 |
| 13 | POST batch（3 事件） | 200 events=3 acked=4 | PASS | 1 |
| 14 | POST clipboard（set marker） | 200 | PASS | 1 |
| 15 | GET clipboard | 200 containsMarker=true | PASS | 1 |
| 16 | POST file {op:put,1MiB→inbox} | 200 | PASS | 6（5 次 CONNECTION_REFUSED 退避） |
| 17 | POST file {op:get} | 200 bytes=1048576 put/get SHA256 一致 | PASS | 1 |
| 18 | POST drag（不支持形状） | 501 qfcore-route-unsupported | PASS | 1 |
| 19 | POST /session/sess-1/close | 200 closed=true | PASS | 1 |
| 20 | GET /status（关后） | 200 state=idle | PASS | 1 |
| 21 | GET snapshot（关后） | 404 session-not-found | PASS | 1 |

## 零 8443（第四跑，隔离链范围，`evidence/logs/04-zero8443-residue.log`）

- ss 采样 561 行（只采 19447/18101/controller 行）：
  含 `:8443` **0**，含 `:19447` 113，含 `:18101` 448。
- strace 原件（`-s 0`，只含地址/端口无载荷）
  `sin_port=htons(8443)` 全 **0**：driver 0（拨 18101 共 1）、
  bridge 0（拨 19447 共 736，含其 spawn 的 controller 子进程）、
  server 0、agent 0（拨 19447 共 617）。
- 生产 8443 与现有隔离 19443 在东京机上本就存在，零 8443
  只对本隔离链成立；19443 pid 1568704、8443 LISTEN
  开跑前/后未变（preflight 与 residue 原件）。

## 残留与收尾

- 第四跑后：19447 无监听、18101 仅 TIME-WAIT、本目录进程 0
  （residue 原件中 run-dir processes 两行系 ssh 命令自身与 tee）。
- 东京目录保留：物料、四跑 logs、state/（含密钥 0600，
  未取回）、share/inbox 1MiB 文件、probe 件。
- 本地证据脱敏扫描：无 token 明文/私钥/account_token 值
  （仅公开钉扎、文件名与 account pubkey）。
- 证据入仓 `docs/qa/evidence/gate8-http-witness-20270102/`，
  登记 `docs/qa/GATE8-HTTP-WITNESS-20270102.md`，
  独立候选分支 `candidate/gate8-http-witness-20270102`
  （基线 759d0fc9，只加证据与登记，不改代码）。

## 原件清单（`evidence/`，入仓同构）

- `results.json`（第四跑）及 `results-run1/2/3.json`；
  `logs/`（第四跑全套：preflight/provision/http-token/
  bridge-probe/zero8443-residue、server/agent/bridge/driver
  日志、ss-samples、strace 四原件）、`logs-run1/`、
  `logs-run2/`、`logs-run3/`、`logs-abort-timewait/`。
- `run-console*.log`（四跑+中止）、`run-tokyo.sh`、
  `http-driver.cjs`、`probe.sh`、`probe-server.log`、
  `probe-agent.log`、`bridge-config.json`、`SOURCE-HEAD.txt`、
  `src-SHA256SUMS.txt`、`SHA256SUMS.txt`（证据目录逐件哈希）。
