# 八门新44件包实体东京见证（2027-01-02）

结论：**新包实体已传东京隔离、解包后以包内 src + 包内 kernel-bin
同次运行 bridge HTTP 全链 21/21，零 8443 成立；但 44 件包本身
不自足**——桥加载缺包外两件 channel 模块，补同源头两件后才跑通
（见下）。mock agent 明示，不自称正式通过，八门仍 HOLD 待复审。
未合 main、未切生产、未删 MC、未推仓、未碰用户电脑前台。
无注入样本（`../injection-samples/` 空）。

## 包身份与运行成员对应（同次）

- 包实体：`qfremote-assistbridge-gate8-44.tar.gz`，7,852,777 B，
  SHA256 `ad7f5d288e65b396c013d0a40b22cf5f9c42e4439aae77b42b37e6566641526e`，
  本地与东京传输后一致（`logs/00-preflight.log`）。
- 源头 `759d0fc9d48302aa03b30ccd13af6ef9f6256d1c`
  （`candidate/gate8-m3-wiring-20270102`），成员 44
  （40 in-repo + 4 external-binary），东京解包后逐件
  size+SHA256 对 `PACKAGE-MANIFEST-44.json` **44/44 OK**
  （preflight 原件逐件列明）。变更三件：
  bridge.js `a970c78c…`、mc-session.js `2c2dcea6…`、
  qfcore-channel.js `b45c6f10…`。
- 运行成员（同次进程命令行见 `logs/03-bridge-probe.log`）：
  `node /opt/qfcore-gate8-repack-20270102/package/server/assistbridge/src/bridge.js`
  （transport=qfcore，config+env 双写，controlEnabled=true）+
  `package/kernel-bin/qfcore-{server,agent,controller,account}`
  （0.1.0-alpha commit `91d6e5c6…`，四件 SHA 与 manifest 一致）。
- 隔离：东京新目录 `/opt/qfcore-gate8-repack-20270102/`，
  回环 only，qfcore `127.0.0.1:19449` UDP、bridge
  `127.0.0.1:18103` TCP+UDS；避生产 8443、现有隔离 19443
  （pid 1568704 全程未变）、上轮 19447/18101。
- 驱动复用上轮 `http-driver.cjs`（SHA256 `a1d552c6…`，与上轮
  stage 同件），纯 HTTP 打真实路由，不直调 QfcoreChannel/CLI。
- mock 明示：agent `--mock`，`platform=linux mock_mode=true`，
  capture/input/clipboard/audio/privacy_lock=mock-only
  （`logs/agent.log`）；snapshot `image=null` 诚实形状。
  证明 HTTP 入口→QfcoreChannel→qfcore 全链，不是真桌面。
- 本地新签 provision（密钥在东京 state/ 0600，未取回；证据只含
  公开钉扎与 acct-1/dev-1/sess-1 标签）；HTTP token 由包内
  tokens.js TokenStore 签发（role=assistant、boundNodeId=dev-1），
  明文不入证据。脱敏扫描：无 token 明文/私钥/account_token 值。

## 包不自足发现（三跑原件全留）

1. 第一跑（包实体-only，`logs-run1-entity-only/`、
   `run-console-run1-entity-only.log`）：桥起不来，
   `ai-fast-routes.js:17 Missing product-session/channel-open.cjs`，
   RUN_RC=6，0/21。该模块不在 44 件内。
2. 第二跑（只补 channel-open，`logs-run2-one-supplement/`）：
   桥仍起不来，`channel-open.cjs:13` require
   `./channel-choice.cjs` MODULE_NOT_FOUND，RUN_RC=6，0/21。
   ai-fast-routes 注释明言「Production ships the two channel
   modules inside the bridge bundle」——两件均不在 44 内。
3. 第三跑（补齐两件，`logs/`、`results.json`，正式见证跑）：
   **21/21**，driver_rc=0。补件取自同一源头
   `git show 759d0fc9:server/product-session/channel-{open,choice}.cjs`，
   SHA256 `befc3e99…` / `f483977e…`，置于
   `package/server/product-session/`（源码树原位），原件存
   `supplement/product-session/`，preflight 与
   `PACKAGE-IDENTITY.txt` 均登记为包外补件。
   注：上轮 HTTP 见证 src 布局下 `../../product-session`
   恰解析到东京 `/opt/product-session/`（2026-12-27 生产残留，
   两件哈希与源头一致），故上轮未暴露此缺件；本轮包内布局
   无此巧合，缺件实锤。建议重组包补入两件（或登记为包外依赖）
   后再做纯实体复跑——本见证不冒称纯 44 件自足。

## 第三跑逐项（`results.json`，PASS 21/21）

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
| 12 | text | 200 events=1 acked=1 | 5（CONNECTION_REFUSED 退避） |
| 13 | batch 3 事件 | 200 events=3 acked=4 | 1 |
| 14 | clipboard set | 200 | 1 |
| 15 | clipboard get | 200 containsMarker=true | 1 |
| 16 | file put 1MiB | 200 | 2（退避 1 次） |
| 17 | file get | 200 1048576 B put/get SHA256 一致 | 1 |
| 18 | drag 不支持形状 | 501 qfcore-route-unsupported | 1 |
| 19 | session close | 200 closed=true | 1 |
| 20 | GET /status 关后 | 200 state=idle | 1 |
| 21 | GET snapshot 关后 | 404 session-not-found | 1 |

偶发 QUIC CONNECTION_REFUSED 仍在（text 5 次、file-put 2 次
尝试，驱动同请求 3s 退避上限 10 次，attempts 入证据）；
bridge 如实回 502 不回退 legacy。

## 零 8443（第三跑，隔离链范围，`logs/04-zero8443-residue.log`）

- ss 采样 566 行（只采 19449/18103/controller）：含 `:8443`
  **0**，含 `:19449` 114，含 `:18103` 452。
- strace 原件（`-s 0` 只含地址/端口）`sin_port=htons(8443)`
  全 **0**：driver 0（拨 18103 共 1）、bridge 0（拨 19449
  共 712，含 spawn 的 controller）、server 0、agent 0
  （拨 19449 共 642）。
- 生产 8443 LISTEN 与现有隔离 19443 pid 1568704 开跑前/后
  未变；零 8443 只对本隔离链成立。

## 残留

- 第三跑后：19449 无监听、18103 仅 TIME-WAIT、本目录链进程 0；
  东京目录保留包实体、解包树（含补件）、三跑 logs、state/
  （密钥 0600 未取回）、share/inbox 1MiB、put/get 文件。
  第三跑 SSH 客户端曾 broken pipe，远端脚本自行跑完，
  driver_rc=0 与 cleanup 落盘为据（RUN_RC 未回传）。
- 本地证据：本目录（results.json、三跑 logs、run-console×3、
  run-tokyo.sh、http-driver.cjs、bridge-config.json、
  PACKAGE-IDENTITY.txt、manifest、supplement 两件、
  SHA256SUMS.txt 逐件哈希）。
