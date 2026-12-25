# 视频 V7：体验优化（流畅性 / 连接性 / 稳定性，隔离）

基于 V1–V6 同一候选的增量；不改权限入口、不改默认门禁（`enabled:false`）、不部署、不合 main。所有数字均为本地合成/回环，不是真机成绩。

## 1. 操作流畅性

### 1.1 合帧调度（coalescing）
旧行为：每个接受的 delta 都触发一次整屏 JPEG 重编码（`onTile` 同步 `image()`），60 个 tile 就是 60 次整屏编码。
V7：体验档设置 `framePacingMs` 后，窗口内到达的 delta 只更新合成器栅格并置脏；到点（定时器、`tick()` 或手动 `flush()`）只编码一次最新完整帧。中间帧不编码、不排队——只交付最新。
- 体验档：`responsive` 8ms、`balanced` 16ms、`eco` 33ms（`adaptivePacing:true` 时上限 `maxPacingMs=66`，按 encode EMA 自适应）；`legacy` 0ms 为默认，保持原同步语义。
- 首帧（`lastPublishAt=-Infinity`）总是立即冲刷，不增加开流等待。
- `flush(sessionId)` 用于确定性冲刷；`tick()` 在脏且到点时兜底；`dispose()`/关会话会清掉待发定时器。
- 指标（`health()`/`stats`）：`publishedFrames`、`encodeCount`、`coalescedTiles`（未单独成帧的被合并 tile 数）、`encodeMsLast/Ema`、`pendingDeltas`、`flushScheduled`。
- 实测（`evidence/pacing-bench-local.json`）：640×480 合成 30 delta 突发，legacy 31 次编码 1573.82ms → V7 2 次编码 49.76ms；`frameSeq` 终值同为 31。**本地合成基准，非端到端。**

### 1.2 首帧/故障恢复更快
- `requestKeyframeOnOpen`：有效 Pro 流建立即发关键帧请求（限流），不空等 2s stale 看门。
- `keyframeOnReject`：`no-baseline`、`geometry-mismatch`、`decode-failed`、`out-of-bounds-tile` 等拒因立即触发关键帧请求，受 `keyframeRequestGapMs`（默认 500ms）限流；`stale-seq` 不触发，避免被旧包刷请求。
- 看门（2s/5s）、`FRAME_STALE`、停止释放逻辑不变。

## 2. 连接性

### 2.1 重连策略 `video-reconnect.js`
- `createReconnectPolicy({baseDelayMs=250,maxDelayMs=8000,factor=2,jitter=.2,maxAttempts=8,random})`：
  - 仅已知瞬态码重试：`TRANSPORT_DOWN`、`NETWORK_LOST`、`NETWORK_CHANGED`、`FRAME_STALE`、`SESSION_TIMEOUT`、`SERVER_BUSY`；
  - 指数退避 + 有界抖动（`[1-j,1+j]`），到 `maxDelayMs` 封顶；超过 `maxAttempts` 停；
  - `explicit:true`、`ENTITLEMENT_EXPIRED/REVOKED/DOWNGRADED`、`TOKEN_*`、`SESSION_REPLACED`、`PAUSED_BY_USER`、`OWNER_TAKEOVER` 及任何未知码 → `stop`；停止后粘滞，只有 `onConnected()` 复位。
- `evaluateResume(facts, now)`：全部必需事实为真才返回 `{ok:true, needsKeyframe:true}`——同账号 `accountMatch`、同设备 `deviceMatch`、机主同意 `ownerConsent`、票据有效 `ticketValid`、未被用户暂停、`entitlementCurrent`、未过期 `expiresAtMs>now`。缺一即拒（fail-closed）；本函数不做授权，授权仍由父线 `authorize` 判定。
- 策略本身无定时器、无网络、无凭据；由调用方按返回的 `delayMs` 自行重试。

### 2.2 新纪元重连 `service.reconnect()`
`reconnect({sessionId, deviceId, generation, token, mode})`：
- 同一 `deviceId` 绑定校验（`DEVICE_MISMATCH`），仍走既有 `authorize` 权益判定；
- 新 generation 时 hub 关闭旧会话（等待者以 `SESSION_REPLACED` 唤醒）；service 丢弃旧合成器水位、旧冲刷定时器、旧回执通道，重建新状态；因此新纪元 tile 可从 `seq=0` 重新开始，不会拿旧水位误拒；
- 返回 `reconnect:true, needsKeyframe:true`，并请求关键帧（`reconnect` 原因，受同一限流）。
- 旧会话关闭仍触发既有释放（输入清理、未决回执置 `UNCONFIRMED`、不重放）。

## 3. 稳定性

### 3.1 HTTP 背压
- `res.write()` 返回 false 时置 `backpressured`，停止写帧；在 `drain` 前到达的帧只保留最新一帧，更早的待发帧丢弃并计入 `droppedFrames`（adapter 级、`hub.noteConsumerDrop`、`health().droppedFrames`）。
- `drain` 后只写最新帧；控制事件（stalled/recovered/heartbeat）也感知背压；`cleanup` 移除 drain 监听与定时器。
- 不再把旧像素排队堵住新帧；慢消费者可被 `health()` 看见。

### 3.2 健康观测与生命周期
- `service.health(sessionId)` / `GET /session/:id/health`：`generation/mode/tier/frameSeq/frameAgeMs/stalled/droppedFrames/pendingDeltas/flushScheduled/coalescedTiles/encodeMsLast/encodeMsEma/encodeCount/publishedFrames/keyframeRequests/receiptPending/activeBatch/profile/framePacingMs`。无会话返回 `{ok:false,code:'SESSION_NOT_FOUND'}`。
- `service.dispose()`：关闭所有 hub 会话（触发释放）、teardown 全部状态（清定时器、关 watchdog、断开回执通道）、清绑定；`disposed` 后 `open` 返回 `SERVICE_DISPOSED`、`onTile` 返回 `NO_CODEC`、`tick` 无操作；重复 dispose 安全。
- `hub.closeAll(code, reason)`、`hub.noteConsumerDrop(sessionId,count)`、`hub.stats().droppedFrames` 为通用补充。
- 回执/批次/释放既有语义未变：物理松键仍恒 `physicalReleaseVerified:false`。

## 4. 实测

新增 `video-experience.test.cjs` 10 个用例全部通过；全套 Node 88/88、Python 11/11。覆盖：体验档解析、合帧+`tick` 冲刷、`flush` 确定性、开流/拒帧关键帧限流、退避/停止/重置、恢复前提各项拒绝、reconnect 新纪元、health 数值、dispose、HTTP 背压丢帧与 health 路由。
基准：`evidence/pacing-bench-local.json`（合成）、`evidence/codec-bench-local.json`（本地 codec）。均为本地隔离证据，不是真机/现场成绩；真实 tile、宿主回执、三组五段仍为 0。
