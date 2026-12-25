# 快速通道 Pro 隔离、authority 安全降级与可打点

依据：站长 2026-12-25 16:10 CST 最高优先级追加令。代码位于独立分支 `feat/qfr30-formal-eight-20261225`（本轮从 `c36b19d5…` 继续），未合 main、未部署、未签名、未上架。

本文件登记的是**仓库实现决定与本地隔离回归**，不是生产/真机正式验收。全流程真机断连、真实宿主、生产票据与真实到期仍需另行核对；正式 0/8 口径不动。

## 1. authority 策略（取代 17 号文的 advisory 默认）

| 情形 | 判定 | 理由 |
|---|---|---|
| 签名正确，签发时间新，account+deviceId+keyId+nodeId+tokenId 全等 | allow | 当前真实权益+设备/令牌绑定；刷新 `fastAuthorityGoodMono` |
| 新鲜签名快照只有 `keyId` 变化，account+deviceId+nodeId+tokenId 同一 | `drift`，默认允许 | API key 重签发不是账号/设备撤权；只限同一会话令牌，不能借别人的令牌 |
| 新鲜签名快照 `tokenId` 不同（或 account/device/node 不同） | revoked，拒绝 | 不是漂移，是跨账号/设备/令牌借用；不能拿同设备另一 token 借票 |
| 新鲜有效签名快照不含当前绑定 | revoked，拒绝、无宽限 | 真实的撤权/过期/换绑结果 |
| 签名错误、篡改、无有效签名 | revoked，拒绝、无宽限 | 不把源损坏当用户撤权放行 |
| 新鲜匹配签名快照只是超时（stale，1s 以上） | 有界宽限内允许 | 签名+绑定仍证明最近有效；超过 `fastAuthorityGraceMs` 不续期 |
| 文件缺失/空/读失败/过小/过大/格式损坏 | 只有上一次 fresh allow 的 `fastAuthorityGoodMono` 还在 grace 内才允许 | 不因短时 publisher 重启/竞态误拒正在跑的 Pro；**不全新放行、不无限放行** |
| 任何情况下缺少 account/deviceId/keyId 的“永久 Pro”票据 | 拒绝 `FAST_AUTHORITY_IDENTITY_MISSING` | 空字段不能当通配符；正式票必须带账号/设备/API-key 身份 |
| ticket `exp` 缺失、已过、或签发超过 5 分钟 | 拒绝 `ENTITLEMENT_EXPIRED` | 防止永久重放/过长命 ticket；正常 mint 的 120s TTL 不受影响 |
| token 过期、被移除、或 `boundNodeId !== sess.nodeId` | 拒绝（文件 authority 与函数 authority 都先验） | 令牌不因文件路径不同绕过设备绑定 |

- 宽限默认由 1500ms 调整为 **10000ms**（`server/assistbridge/src/config.js`）。理由：覆盖 publisher 短暂重启、桥 250ms 刷新周期、启动竞态，并保住“174 帧已经通了”的好流；不是无限放行。超过窗口：正在看的流结束并标 `ENTITLEMENT_UNAVAILABLE`（503 语义），不冒充“被撤权”；重新 `fast/open` 得到 503，不得新开快速通道。只有新的真实 allow 才会恢复。
- `fastAuthorityStrict:true` 仍是可选更严模式：拒绝 keyId 漂移（要求五元组全等）；不会关闭新鲜 omission/错误签名/过期的拒绝。
- **不踢错**：别的账号/设备的错票只拒绝本次请求，不得 `dropFast` 当前已有效会话、不得释放其按键；只有当前 `fastClaim` 同一 account+deviceId+keyId 的过期/撤权才停该会话。`/fast/metrics` 在 ticket/authority 校验后只读，不改变状态；即使 `fast/close` 之后也可读取该会话的既有打点。
- 原因来源：`server/assistbridge/src/fast-lane-gate.js` 与 `server/product-session/fast-lane-gate.js` 保持逐字一致；`verifyTicket` 校验有限 exp/TTL、revoked 与权益；`inspectFastAuthority` 区分 key 漂移与 token 不符；`ai-fast-routes.js` 的 `authorityState/authorityAllows/authorityRefusal` 实施上表。

## 2. 快速通道稳定性

沿用 17 号文已合入的 da34 修复并追加可验证打点：

- 背压（客户端停读/窗口遮挡）：`fastStreamBlocked=true`，后续新 tile 不再推到订阅（只留 frame-plane 最新一帧），旧流在 `fastBackpressureResetMs`（默认 1500ms）后 `res.destroy()`，标记 `fastLaneResumable=true`，下次 `GET /fast/stream` 同票回原会话并请求关键帧；旧队列不 flush。
- 网络/切应用 socket 消失：`CLIENT_CLOSE`/`WRITE_FAILED` 只停快速 lane、松开快速按键、`fastLaneResumable=true`；下次同票 GET 自动 `session.open()` + `plane.requestKeyframe()` + `_requestSharedRefresh`，不需要新授权/重绑。未点主动断开不会自动 `/fast/close`。
- 主动断开：`POST /fast/close` 设 `fastLaneResumable=false`，清 timer，`session.disconnect()` 入 `stopped`；之后迟到的自动 GET 只回 409 `FAST_CLOSED`，不会复活；等待 250ms review 后 `fastOpened` 仍 false。需要用户显式重新 `/fast/open`。
- 宿主繁忙/画面停更：保留 frame-plane watchdog 的 `state` 事件与 1s `_requestSharedRefresh('fast-watchdog')` 请求关键帧；不会把旧帧当新帧。
- 订阅失败（权威拒绝/过期）：`dropFast` 只停快速并释放按键，不误杀普通 `/frame/latest`、`/frame/region`、`/ai/op` 快照基础通道。普通会员仍走 `createFastSession({tier:'snapshot'})`，`subscribe/batch` 永远返回 `FAST_LANE_PRO_REQUIRED`；取消普通不等于取消 Pro 的既有会话状态（不同 Bridge 会话隔离）。

## 3. 观测打点（`GET /session/:id/fast/metrics`）

`ai-fast-routes.js` 的 `fastMetrics(sess)` 懒初始化，按会话累计；`/fast/status` 不改变结构，新增独立只读 metrics。所有字段为本地服务端消息级打点（不是网络 RTT、不是真机像素/物理回读）：

- `open`: `count`, `lastMs`（本次 `/fast/open` 处理至成功写响应）, `failures`
- `stream`: `starts`, `resumes`, `active`, `firstFrameMs{samples,meanMs,p95Ms,maxMs,lastMs}`, `frameCount`, `intervalMs{samples,meanMs,p50Ms,p95Ms,p99Ms,maxMs,jitterMs}`（连续交付帧间隔的均值/分位与相邻绝对差均值）, `droppedOldFrames`（背压期间新 tile 未推送的计数）, `backpressureResets`, `ends{code:count}`, `unexpectedEnds`, `lastEndCode`
- `recovery`: `count`, `lastMs`, `meanMs`, `maxMs`（上次 stream 结束到重连首帧；包含断网/切后台/背压重启后的首帧）
- `input`: `ops`, `ok`, `frameChanged`（收到宿主回执且下一帧序号改变的回显次数）, `receiptMs{samples,meanMs,p95Ms,maxMs}`（单次 `/fast/input` 服务端等待宿主回执耗时）
- `authority`: `drops`, `lastDrop`（仅权威失败导致的快速 drop；用于核对网络断/切应用是否被误记成撤权）

测试摘要：`server/assistbridge/tests/fast-isolation-20261225.test.cjs` 5/5，覆盖 ordinary/client flag/body claim 拒快速且快照基础操作仍 200；fresh omission、bad signature、过期/撤销、身份/token/device 不符拒绝；同 token 的 keyId drift 允许、不同 token 拒；缺失源起点拒新开、已有效流 174 帧+短暂宽限后 fail-closed；过期方票释放按键；跨账号错票不踢掉有效 Pro；两独立 Bridge 并发分辨 100/200 画面；metrics 字段与恢复/主动断开。复跑入口在仓库 `server/assistbridge/tests/`；真实真机长流/断网证据仍缺，不用本地夹具替代正式。

## 4. 权益文案同步

`website/official/pricing/index.html`、`server/webapp/index.html`、`windows/about.html`、`android-app/lib/ui/me_page.dart` 同步为：有效 Pro 才有快速低延迟视频流+快速键鼠；普通保持快照式/基础功能不故意降速；服务端按真实权益，到期/撤权仅停快速并松键；跨账号/设备/票据/改本地状态/重放都不通。未改价格、未宣称已生产上线。
