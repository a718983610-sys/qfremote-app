# 长流稳定 / 权益隔离 / authority 安全降级（2026-12-25 16:10 追加）

分支 `bot/qfr30-formal-acceptance-20261225`（从 `bot/qf-bridge-fix-20261225@da34e878` 起）。
本轮针对站长 16:10 最高优先级令，在既有 default-open/背压/关键帧恢复基础上继续补。
未合并 main、未部署、未签名、未上架；**正式验收仍 0/8，线上仍 2.4.4**。
本文件里所有测试均是本地 fake/隔离证据，**不是东京真机或长流验收通过**。

## 1. 决定与理由

### 1.1 有效 Pro 的连续权益来自“新鲜签名 authority”，不是永远重用 120 s 入场票

- 入场 `verifyTicket` 仍要求短时 HMAC 票（默认 120 s）签名、未过期、claim 仍为 Pro/未撤权；
  未通过就不开新 fast 通道。
- 一已打开的 lane（fastOpened 或 fastLaneResumable）在票过期后，**只有** `authorityState`
  为 `allow`，或同一 account+deviceId+nodeId、仅 keyId/tokenId 重发的 `drift` 时，才允许用
  原 pin 的同一票继续/恢复；`verifyTicket` 仍把过期票标为 `ok:false`，普通入口从不把它当允许。
  - 理由：旧代码在 `valid()` 和 `fast-session.gate()` 每 250 ms 仍查初始票 exp，长流/切后台
    超过 120 s 会被误报 `ENTITLEMENT_EXPIRED/FAST_LANE_REVOKED`；174 帧通会断在票到期，
    与“有效 Pro 长流不断”冲突。fresh authority 才是当前 Pro/绑定的权威。
  - 新字段：`sess.fastAuthorityFresh`；`authorityAllows` 仅在 allow/drift 且非 strict 时置
    true；`createFastSession` 增加注入的 `authorityFresh` 回调，gate() 仅该回调为 true 时
    跳过票 exp。每次 gate 仍调 `liveAuthority()` 重验 authority。
- **真实过期/撤权/归属绑定**：
  - fresh signed snapshot 缺本绑定（`FAST_AUTHORITY_NOT_BOUND`）→ revoked，仍拒；
  - `claim.revoked`、claim Pro 已过期、token 已过期/缺、`pinTicket` account/device 不符、
    token boundNodeId 不符 → 仍拒；
  - `fast/open` 新建仍需新鲜有效票；上述“过期票续走/恢复”只在既有 lane 且 fresh authority
    allow/drift 时生效，不接受客户端传参或本地状态。
- **授权源异常安全降级**：`stale/unavailable/签名坏` 的 sidecar 仍只按短时票放行（此时
  `fastAuthorityFresh=false`），票 exp 由 fast-session.gate() 和 valid() 继续强制 → 最长
  不超过原票剩余寿命；过期后立即 dropFast。**不是一律放行**。fresh NOT_BOUND 仍真拒。
  严格模式 `fastAuthorityStrict:true` 仍可恢复原五元组全等/1.5s grace 语义。

### 1.2 长流不被 idle/max 定时器误杀；显式断开才停

- 新增 `bridge._fastStreamKeepsAlive(sess)`：仅当 `state==='live'` 且
  (`fastStreamEnd` 活跃 或 `fastLaneResumable===true`）为 true；设置
  `fastStreamKeepsAlive:true` 可关。
- `_tick` 的 max-duration/idle-timeout 对活跃或可恢复 fast lane 不执行；`_unifiedHealthAdapter`
  的 `inputAvailable` 期限合取、`_inputGateCheck` 的期限门、租约的 absoluteRemainingMs、
  `_isOrphanSession` 同口径，避免“超时后输入被拒/被判孤儿可抢/被别的助手清理”。
- `end('CLIENT_CLOSE'|'WRITE_FAILED')`、`BACKPRESSURE_RESET` 后 `fastLaneResumable=true` 会保持
  会话等同一客户端返回；`/fast/close`（含 endSession）和真实撤权 `dropFast` 清
  fastOpened/fastLaneResumable → 原 idle/max 期限立刻恢复。**显式 fast/close 后不会自动复活**
  （resumable false；只有重新走完整鉴权的新请求才能再开）；未点断开时 `CLIENT_CLOSE` 仅转
  resumable，不算结束用户会话。
- 保守边界：长时间 `fastOpened=true` 但从未建立 `fastStreamEnd`、且 resumable=false 的
  “只 open 不订阅”仍按普通 idle 回收；不会因此让任意普通会话无限占位。

### 1.3 可测打点（服务端进程内，认证后的 `/status`）

`GET /status` 新增 `fastStream`（取自 `sess.fastStreamStats`）：

- `streamOpenCount`、`framesThisStream`、`framesTotal`、`firstFrameAt`、
  `firstFrameLatencyMs`（stream 开始到首帧）、`lastFrameAt`、`lastIntervalMs`、
  `maxIntervalMs`、`meanAbsIntervalDeltaMs`、`intervalSamples`（帧间隔抖动，mean absolute
  successive interval delta）、`streamStartedAt`、`lastStreamCloseAt`、`streamEndCount`、
  `endedByCode{}`、`backpressureResetCount`、`lastEndCode`、`lastReconnectMs`（上一次结束到
  下一次 `/fast/stream` 打开，含关键帧等待起点）。 
- 只包含计时/计数/状态码，不含 ticket、密钥、账号 PII。进程重启/会话结束清空。
- **未实测的真实项**：真机首帧/真实帧率/抖动/输入回显/重连恢复时间、长流、切应用往返、
  活动画面、断连=0、撤权误报=0 仍需父线用真设备/真 Pro 账号在东京跑；本文件数值是本地
  fake 计时，不可冒充。现有 `openTimings`/`open-failure` 仍可用于 open 阶段。
- 输入回显仍以既有 `hostAck/effectVerified` 分类为准；不计假的 host executed。

### 1.3.1 本地合成打点实测（仅仪表/本地回路，不是真机或东京成绩）

新增 `tools/qfr-cohort/bridge-longstream-bench-20261225.cjs`，本机 fake bridge + 100x100
合成瓦片、每 16 ms 喂一帧，共 180 帧（证据 `_eight/evidence/longstream-bench-local.json`）：
本机 fast/open 6 ms；stream 打开 6 ms；首帧 7 ms；**180/180 帧到达**，
到达第 180 帧用时 3459 ms（合到平均 51.85 fps，受 16 ms 定时器/调度影响，不是设备上限），
最大帧间隔 31 ms、mean absolute successive interval delta 3.44 ms（178 样本）。
随后模拟客户端关闭并等 120 ms 再同票 GET：恢复 200，`lastReconnectMs=125`，关键帧首帧已出；
背压后等 170 ms：`BACKPRESSURE_RESET`、旧 socket destroyed、`resumable=true`、下一次 GET
200（`lastReconnectMs=42`，关键帧出 frame），stats.backpressureResetCount=1。
（这是同一台机器上的本地 fake，**不能报成东京实测**，也没有真实输入/宿主回执。）

既有 `frame-plane.test.cjs` 的 in-process 计时也打印本地值（全部 fake hostReceipt、
非真机）：latestCompleteMs median 0.080 / p95 0.135 ms（n=31）；receiptMs median 0.019 /
p95 0.075 ms；batch8Ms median 0.146 / p95 0.556 ms（n=11）；recoverMs median 0.0005 /
p95 0.0049 ms（n=31）；还有一个 fixture 普通反馈 35.29ms vs Pro 1.58ms、普通首帧 38.12ms vs
Pro 5.05ms、inputReceipt 5.46 vs 3.04ms、authorityRecovery 2.51ms、continuous 2002.51ms/20 帧，
`actualHost:false`。这些只证明本地仪表能报数；**不是真机速度，不构成正式验收**。

### 1.4 既有隔离/背压规则保持

- 普通会员不能 fast（`fast/open`/`fast/stream` 仍以 claim/ticket、authority、pin 等门检）；
  Pro 到期/撤权只 `dropFast`（释放键、结束该条快），桥会话与普通快照不关闭。
- 原有：fast stream 新 GET 替换半开旧流、`BACKPRESSURE_RESET`（默认 1500 ms）destroy 旧
  socket 丢 backlog、`plane` 只保最新、关键帧失效 + shared refresh、同票恢复。
- 独立负测/边界：`frame-plane.test.cjs` 的错 keyId/空 authority/撤权用例设
  `fastAuthorityStrict:true` 保持原断言（opt-in 严格）；新加长期票/缺 authority 负测在
  `bridge-fix-20261225.test.cjs`。

## 2. 本轮实跑（本地，不是真机）

- Node 全量（`server/assistbridge/tests` 全部 `.test.cjs/.js` + `test-mg09-rework4.cjs`）：
  **212 tests / 212 pass / 0 fail**，33.2 s（`_eight/logs/newvideo-node-all.log`）。
- 新增长流回归（均在 `bridge-fix-20261225.test.cjs`，共 13 个测试，全过）：
  1. fresh authority 的既开 lane 过 120 s 短票 exp 后继续出帧；票过期状态下同票 GET
     stream 恢复 200 + awaitingKeyframe；authority 改 false 后 stream 以
     `FAST_LANE_REVOKED` 结束、session 仍 live（普通通道未被误杀）。
  2. authority missing/stale 时票过期后 lane 结束、resumable=false，过期票再 GET 403；
     证明安全降级受票 exp 约束，不是 allow-all。
  3. active fastStreamEnd 或 fastLaneResumable 时人为将 openedAt/lastEffective 调过期限，
     `_tick` 不关闭；清除标志后 `_tick` 分别按 max-duration/idle-timeout 关闭。
- 同前：`dc-checks` 46/46、g1 23/23、rework2 55/55、rework3 100/100、rework4 29/29、
  wiring 12/12、u6 12/12（在 da34/ea26 时的运行；本轮只改 fast 路径/期限，未重跑这些旧
  脚本，不能把旧日志说成本轮新跑）。
- **未完成**：东京真机 fast 403 后的 174 帧长流复测、普通/Pro 两组真实账号、两台设备并发、
  实际过期/撤权、网络抖动/短暂断网/窗口遮挡、真机长流帧间隔与断连次数、官网与软件内权益
  对比文案（另一个 3.0 会话范围）。正式验收仍 **0/8**，不报通过。

## 3. 复验顺序建议（父线，未执行）

先只读看 `/status.fastStream` 与 `/status.queue/openTimings`；用普通账号请求 fast → 应
`FAST_LANE_PRO_REQUIRED` 且 snapshot 可用；有效 Pro open+stream 长于 120 s（保持 fresh
authority）应不断；切后台/返回应只见 resumable 后新关键帧，不算用户断开；主动
`/fast/close` 后不得自动复活；以真实撤权/过期账号验证 403 + 普通 snapshot 仍可用。
任何 403 请回传 `why/authorityState`，不要贴票据。
