# 八门46件组合包纯自足东京复跑（2027-01-02）

结论：**46件组合包（原44 + 两件 channel 模块）已重组，东京隔离以
46件包实体纯自足同次复跑 HTTP 全链 21/21、零 8443**，不借包外
任何模块（无 supplement）。mock agent 明示，不自称正式通过，
八门仍 HOLD 待复审。未合 main、未切生产、未删 MC、未推仓、
未碰用户电脑前台。无注入样本（`../injection-samples/` 空）。

## 新包身份（`../package46/`）

- 包：`qfremote-assistbridge-gate8-46.tar.gz`，7,854,516 B，
  SHA256 `7337809284230c7adf0a16e96fa9fe8bf8f6bf7a5c85fe864143ae355bf6c9f1`。
- 组成 46 = 42 in-repo + 4 external-binary；原44件逐件不变
  （size+SHA 对原 manifest 44/44），新增两件取自同一源头
  `759d0fc9d48302aa03b30ccd13af6ef9f6256d1c`
  （`candidate/gate8-m3-wiring-20270102`）：
  `server/product-session/channel-open.cjs` 1,980 B
  SHA256 `befc3e99c6053c0f8205a8ca355ac7b698ccc79e37541cde5d13de73a32ab238`；
  `server/product-session/channel-choice.cjs` 2,589 B
  SHA256 `f483977e79eb0721239d0f9050dabe0a9b8b21223e78c74067b57fe72c67b5f5`。
- 确定性 tar：条目排序、mtime=0、uid/gid=0、uname/gname 空、
  gzip mtime=0 无文件名、PAX、in-repo 0644 / 二进制 0755；
  **两遍构建 SHA 完全一致**（manifest `twoPassSha256` 两值相同）。
  同一构建法复现原44件 tar SHA 精确一致
  （`ad7f5d28…`，manifest `replicate44Check.matchesOriginal44=true`），
  证明除新增两件外打包口径未变。
- `PACKAGE-MANIFEST-46.json` 逐件登记 46 件 path/kind/size/sha256，
  `SHA256SUMS.txt` 登记包 SHA/大小/件数/新增两件。

## 东京纯自足同次复跑

- 隔离目录 `/opt/qfcore-gate8-repack46-20270102/`（新建），
  回环 only：qfcore `127.0.0.1:19451` UDP、bridge
  `127.0.0.1:18105` TCP+UDS；避生产 8443、现有隔离 19443
  （pid 1568704 全程未变）、上轮 19449/18103。
- 包实体传输后 SHA 与本地一致；解包后逐件对 manifest
  **46/46 OK**，tar 成员 46，包树文件数 46 且与 manifest
  路径集精确相等（`package_tree_exact_match=true got=46 want=46
  extra=[] missing=[]`，`logs/00-preflight.log`）。两件 channel
  模块在包内原位 `package/server/product-session/`，哈希同上；
  **无 supplement 目录、无包外模块**，bridge 以
  `env -u NODE_PATH` 启动（preflight `NODE_PATH=<unset>`）。
- 运行成员同次（`logs/03-bridge-probe.log` 进程命令行）：
  `node /opt/qfcore-gate8-repack46-20270102/package/server/assistbridge/src/bridge.js`
  （transport=qfcore、controlEnabled=true）+
  `package/kernel-bin/qfcore-{server,agent,controller,account}`
  （0.1.0-alpha commit `91d6e5c6…`，四件 SHA 与 manifest 一致）。
- 驱动复用上轮 `http-driver.cjs` 未改（SHA256 `a1d552c6…`），
  纯 HTTP 打真实路由。mock 明示：agent `--mock`、
  `platform=linux mock_mode=true`、capture/input/clipboard/
  audio/privacy_lock=mock-only（`logs/agent.log`），snapshot
  `image=null`。证明 HTTP 入口→QfcoreChannel→qfcore 全链，
  不是真桌面。
- 本地新签 provision 与 HTTP token（role=assistant、
  boundNodeId=dev-1）密钥只在东京 state/ 0600，未取回、
  明文不入证据；脱敏扫描无 token 明文/私钥（仅脚本内
  `account_token=<redacted>` 占位行）。

## 逐项（`results.json`，PASS 21/21，fail 0）

| # | 项 | HTTP | attempts |
|---|---|---|---|
| 1 | GET /status 无 token | 401 missing-token | 1 |
| 2 | GET /status | 200 transport=qfcore state=idle configured=true | 1 |
| 3 | GET /devices | 200 dev-1 online | 1 |
| 4 | POST /session/open frames=10 | 200 live 10/10 gaps=0 | 1 |
| 5 | GET session status | 200 live counters 全 0 | 1 |
| 6 | GET snapshot?frames=10 | 200 decoded=10 keyframes=1 gaps=0 image=null | 1 |
| 7 | mouse move | 200 events=1 acked=1 | 1 |
| 8 | mouse click | 200 events=1 acked=2 | 1 |
| 9 | mouse wheel | 200 events=1 acked=1 | 1 |
| 10 | key Enter | 200 events=1 acked=2 | 1 |
| 11 | key char a | 200 events=1 acked=1 | 1 |
| 12 | text | 200 events=1 acked=1 | 1 |
| 13 | batch 3 事件 | 200 events=3 acked=4 | 1 |
| 14 | clipboard set | 200 | 1 |
| 15 | clipboard get | 200 containsMarker=true | 1 |
| 16 | file put 1MiB | 200 | 5（CONNECTION_REFUSED 退避） |
| 17 | file get | 200 1048576 B put/get SHA256 一致 `f954e80a…` | 1 |
| 18 | drag 不支持形状 | 501 qfcore-route-unsupported | 1 |
| 19 | session close | 200 closed=true | 1 |
| 20 | GET /status 关后 | 200 state=idle | 1 |
| 21 | GET snapshot 关后 | 404 session-not-found | 1 |

偶发 QUIC CONNECTION_REFUSED 仍在（file-put 5 次尝试，驱动
同请求 3s 退避上限 10 次，attempts 入证据）；bridge 如实回
502 不回退 legacy。

## 零 8443（隔离链范围，`logs/04-zero8443-residue.log`）

- ss 采样 481 行（只采 19451/18105/controller）：含 `:8443`
  **0**，含 `:19451` 97，含 `:18105` 384。
- strace 原件（`-s 0` 只含地址/端口）`sin_port=htons(8443)`
  全 **0**：driver 0（拨 18105 共 1）、bridge 0（拨 19451
  共 711，含 spawn 的 controller）、server 0、agent 0
  （拨 19451 共 622）。
- 生产 8443 LISTEN 与现有隔离 19443 pid 1568704 开跑前/后
  未变；零 8443 只对本隔离链成立。
- 注：SSH 客户端在 driver 跑完后 broken pipe（同上轮），
  远端 trap cleanup 停链，`04` 计数为同次原始 ss/strace
  文件的事后统计（log 首行明示），非重跑数；21/21 以
  `logs/driver.stdout` 的 `HTTP_DRIVER_SUMMARY pass=21/21`
  与 `results.json` 为据，RUN_RC 未回传。

## 残留

- 跑后：19451 无监听、18105 仅 TIME-WAIT、本目录链进程 0；
  东京目录保留 46 包实体、解包树（恰 46 件）、logs、state/
  （密钥 0600 未取回）、share/inbox 1MiB、put/get 文件。
- 本地：`../package46/`（tar+manifest+SHA256SUMS）、
  本目录证据（results.json、logs、run-console.log、
  run-tokyo.sh、http-driver.cjs、bridge-config.json、
  PACKAGE-IDENTITY.txt、manifest、SHA256SUMS.txt 逐件哈希）、
  `../stage46/` 组装件。
