# 八门补证 B：assistbridge 本体 transport=qfcore 业务链（M3）

结论：**本机回环实跑 FAIL（环境卡点，非业务链结论）**。assistbridge 本体
配置/守卫/HTTP 启动全过、零 8443 成立；但本沙箱禁止未连接 UDP
`sendto`（EPERM，与目标地址无关），QUIC 握手包发不出，业务链 5 项
全部 `HandshakeTimeout { after: 10s }`。未绕过沙箱策略。M3 仍缺证，
须在无此 UDP 限制的隔离机（如东京隔离目录）用同一驱动重跑。

正式不自称通过。未合 main、未切生产、未删 MC、未碰用户电脑前台。
无注入样本（`injection-samples/` 空）。

## 对象与物料

- 应用仓 `app-wt` 分支 `candidate/gate8-fullchain-20270102` 头 `8c091501`
  （`logs/00-preflight.log`）。
- kernel-bin 四二进制 SHA256 与 `SHA256SUMS.txt` 4/4 OK，版本
  `0.1.0-alpha commit 91d6e5c6…`（server/agent/controller/account）。
- mock 明示：agent `--mock`，capabilities 日志
  `platform=linux mock_mode=true`，capture/input/clipboard/audio/
  privacy_lock=mock-only，file_service=native（`logs/agent.log`）。
- 隔离口径：qfcore server `127.0.0.1:19443` UDP、bridge 本体
  `127.0.0.1:18099` TCP + UDS，账号 `acct-1`、设备 `dev-1`，
  本地新签 provision（issuer seed/account key/token 均新生成，
  `state/` 0600，未打印；公开钉扎见 `logs/01-provision.log`：
  issuer_pubkey `23274e58…`、cert pin `7f633eaf…`、
  account pubkey `c5d51114…`，kid `gate8-m3-1`，token 绑
  view/input/clipboard/file/audio 全套）。
- 为何不用 test-keys：kernel-bin 为 release 构建，`--test-keys`
  被开发模式门拒绝（flag+debug+`QFCORE_DEV_MODE=1` 三重门）；
  且适配层 `allowTestKeys` 路径不传 `--server-cert-der`，
  controller 自生成随机 TestTls 钉不住独立 server 证书——该路径
  与独立进程组合不可用。故走生产形状 provision+cert pin，
  `qfcoreAllowTestKeys=false`。

## 接线事实（先于实跑核实）

- `src/bridge.js`（HTTP 本体）对 qfcore 引用 **0 处**：本体路由
  仍只走 legacy 会话层，未接线 `QfcoreChannel`。qfcore 业务能力
  目前只在适配层 `src/qfcore-channel.js` + `config.js` 字段 +
  `mc-session.js` 守卫（3 处 `assertLegacyAllowed()`，行 75/92/98）。
  本轮业务链经适配层本体代码跑（`loadConfig`→`resolveTransport`→
  `QfcoreChannel.fromConfig`→各方法），非 controller CLI 直跑；
  但「bridge HTTP 路由→qfcore」这一段不存在，登记为缺口。
- 守卫只读 env：`QFR_BRIDGE_TRANSPORT=qfcore` 时三入口全拒；
  仅 config `transport=qfcore`、env 未设时 `assertLegacyAllowed()`
  不抛（驱动探针实证）——只改配置文件切 qfcore 挡不住 legacy 拨号，
  登记为缺口。

## 逐项结果（原始计数，`results.json` / `logs/driver.stdout`）

驱动 9 项：**PASS 4 / FAIL 5**，`driver_rc=1`。

| # | 项 | 结果 | 原始证据 |
|---|---|---|---|
| 1 | config-transport | PASS | cfg/env/resolved 均为 `qfcore`，server `127.0.0.1:19443`，allowTestKeys=false |
| 2 | channel-from-config | PASS | controllerBin=kernel-bin，provision+cert 路径齐，account=acct-1 |
| 3 | legacy-guard-env-qfcore | PASS | login/connectControl/connectRelay 拒 **3/3**，码 `LEGACY_TRANSPORT_DISABLED` |
| 4 | legacy-guard-config-only-probe | PASS（信息项） | env 未设时 `does-not-throw`（缺口，见上） |
| 5 | listDevices | FAIL | 3 次尝试全 `list-devices exit=1 … HandshakeTimeout { after: 10s }` |
| 6 | connectFrames(30) | FAIL | `connect exit=1 … HandshakeTimeout`，帧 0/30 |
| 7 | input(5 事件) | FAIL | `input exit=1 … HandshakeTimeout`，acked 无（期望 7） |
| 8 | filePut/fileGet(1MiB) | FAIL | `put exit=1 … HandshakeTimeout`，putSha256 `c5fd499d…`，get 未达 |
| 9 | clipboardSet/Get | FAIL | `clip-set exit=1 … HandshakeTimeout`，marker 未往返 |

本体 HTTP：bridge.js 以 `transport=qfcore` 配置启动成功
（UDS+`127.0.0.1:18099` 监听，`logs/bridge.log`），
`GET /status` 无 token 回 401 `missing-token`
（`logs/03-bridge-probe.log`）——本体活着且鉴权在位，
但如上所述其路由不通 qfcore。

## 零 8443（`logs/04-zero8443-counts.log`）

- ss pid 范围采样 994 行：含 `:8443` **0 行**，含 `:19443` 355 行
  （`logs/ss-samples.log` 原件）。
- 驱动 strace（node+controller 子进程）拨号计数：
  `sin_port=htons(8443)` **0**，`htons(19443)` **56**
  （`logs/strace-driver-ports.log`；原始 trace 含载荷已删，只留端口行）。
- server strace send 行 0、EPERM 0：握手包根本没到 server
  （客户端侧先被沙箱拦），与下节根因一致。
- 注：零 8443 在「业务链未通」前提下成立，只证明 qfcore 模式
  未回退拨 legacy，不证明业务链可用。

## 卡点根因（环境，非代码结论）

`logs/05-udp-diagnosis.log` 原件：

- 未连接 UDP `sendto` → `PermissionError(1, 'Operation not permitted')`，
  目标 `127.0.0.1` / 本机接口 `198.19.0.2` / `8.8.8.8` 全同，IPv6 `::1` 同样 EPERM。
- 已连接 UDP `send` 可达（回环收包成功）；TCP 回环正常（bridge 401 探针）。
- QUIC（quinn）客户端用未连接 socket `sendmsg` 发握手包 → 被沙箱
  策略拦下，agent/controller 均 10s 握手超时；agent 日志 5 次
  `QUIC handshake timed out after 10s` 重连（`logs/agent.log`），
  server 日志只有 ready、无连接事件（`logs/server.log`）。
- 未尝试 netns/代理隧道等绕过手段（任务明令不绕过）。

## 原件清单（本目录）

- `run-assistbridge.sh`（编排，可重跑；换机须改 SRC/BIN 路径）、
  `driver.cjs`（适配层业务链驱动）、`bridge-config.json`、
  `results.json`、`gate8-put.bin`（1MiB 上传源）。
- `logs/`：00-preflight、01-provision（仅公开钉扎）、02-server-listen、
  03-bridge-probe、04-zero8443-counts、05-udp-diagnosis、server/agent/
  bridge/driver 日志、ss-samples、strace 端口行、run-console。
- `state/`：隔离密钥与 provision（0600，不外发）、share/（agent 文件根，
  本轮无文件落入）。
- 收尾已验：隔离进程全清，19443/18099 端口释放，无残留。

## 下一步（给父线）

1. 在无 UDP sendto 限制的隔离机重跑同一 `driver.cjs`+编排
   （东京隔离目录已有同头二进制与 provision 先例），
   业务链 5 项才有结论；本机结果不得记为业务链 FAIL 定性。
2. 代码缺口两件待施工线：bridge.js 路由接线 QfcoreChannel；
   守卫同时认 config.transport（或启动时由 config 注入 env 并校验）。
3. `allowTestKeys` 路径与 release 二进制不兼容，建议适配层
   test-keys 时也透传 serverCertDer，或明示该路径仅 debug 构建。
