# 桥默认开放、fast 403 修复与背压恢复（2026-12-25 追加定版）

> **16:10 追加令修订**：本文第 2 节及后续测试中“authority 缺失/签名错默认 advisory 一律放行”的旧口径，已被《18-fast-pro-isolation-20261225.md》的安全边界取代：保留同 token 的 keyId 漂移和有限宽限，但缺失源不无限放行、不同 token/跨账号/签名错/真实 omission 一律拒绝，并加服务端真实权益隔离与 metrics。以 18 号文为准。

状态：同一候选分支 `bot/qf-bridge-fix-20261225` 上追加，不合并 main、不部署、不签名、不上架。
正式验收仍 **0/8**。本篇是 15:36 后对 16 号文档门禁口径的**取代**；16 的 opening/孤儿/回执/
收件来源调查仍有效。父线 15:36 实测：本机重启后 MeshAgent 双进程与东京 8443 三连接已恢复；
桥 open live 双 HEALTHY、snapshot 1920x1080 fresh、mouse changed=true；但
`fast/open` 与 `fast/stream` 仍 403 `FAST_LANE_REVOKED`，切应用返回有概率卡住。

## 1. 2026-12-25 11:53 站长定版（桥/网关执行）

“QFR 后端不要搞那么多权限”。桥侧落地为**默认能用、默认全开、开关放设置**：

| 原权限门 | 新默认 | 设置键（bridge-config.json） | 仍保留的边界 |
|---|---|---|---|
| 节点白名单 | 不拦；默认开放 | `enforceWhitelist`（默认 `false`） | token 绑定 nodeId 仍是设备归属（`decideOpenGrant`）；显式 `enforceWhitelist:true` 可恢复旧式白名单 |
| 开会话等站长/助手 ACK | **自动 ACK 直通** | `requireOpenAck`（默认 `false`） | 仍写 outbox 通知/审计；`true` 才等 `waitAck`。不再由人工放行 |
| mouse/key/batch/text 默认关闭 | **默认开** | `controlEnabled`（默认 `true`） | 显式 `false` 仍可关闭；保留输入健康/锁屏/期限等安全校验 |
| 文本默认关闭 | 默认开 | `textEnabled`（默认 `true`） | 仅配置回显；路由权限仍看 `controlEnabled` |
| 失败后 recovery gate 默认拦截 | 默认只作提示退避，不挡 open | `enforceRecoveryGate`（默认 `false`） | `true` 恢复 503 recovery-backoff；失败响应仍带 retryAfterMs |
| fast authority 非 allow 即 403 | 默认 **advisory** | `fastAuthorityStrict`（默认 `false`） | 严格模式可 opt-in；真撤权/过期规则见 §2 |
| 无黑名单 | 无默认黑名单 | — | 仅保留恶意批量注册/攻击他人电脑的平台侧风控（不在桥） |

仍保留（不算“可放开的权限门”）：账号归属（token 角色/撤销/到期，`_auth`）、设备归属
（token->nodeId 绑定、ticket 的 account/deviceId/keyId->session node 校验/pinTicket）、
会话单占防抢与 queue、健康/期限/输入状态安全校验、系统安全确认（UAC/扫码/验证码/付款/证件，
桥不代替这些）。没有删除 `friends.html`、没有新增生产入口。

`loadConfig()` 仍把 bridge-config.json 的值覆盖 DEFAULTS：若线上配置文件里还留着
`controlEnabled:false`/`requireOpenAck:true`/`enforceWhitelist:true`，那是用户显式设置，
不会被默认值强改；设置页/父线要“全开”时把它们改 true/false。默认文件为空时新默认即全开。

## 2. fast/open 与 fast/stream 403 FAST_LANE_REVOKED

**原行为**（ea26c99）：`verifyTicket` 通过后还硬性要求 authority 文件在 1s 内新鲜、签名正确
且五元组完全相等。重启东京 authority/bridge 后若文件暂时缺失/陈旧/重签，或 API key/token
重签发导致 `keyId/tokenId` 漂移，`authorityAllows` 直接 false → 403 `FAST_LANE_REVOKED`。
这正是 15:36 的实况现象（open live+snapshot fresh 但 fast 两条都 403）。由于没有东京只读访问，
无法给现场文件做字节级确认；本轮按新政策直接改判定并加“why”诊断：

- 默认 `fastAuthorityStrict=false`（advisory）：
  - `allow`：照常放行并刷新最后一次新鲜时间；
  - `stale`/`unavailable`（文件缺失、0 字节、读失败、超 1 MiB、签名坏、解析坏）：**只审计告警，
    不拦 valid ticket**；
  - `drift`（account+deviceId+nodeId 仍匹配，仅 keyId/tokenId 重发造成不同）：**放行**，因为
    账号+设备+节点归属没变；
  - `revoked`（新鲜签名快照**没有**任何 account/deviceId/nodeId 行，即真撤权；或 token 已撤/过期、
    claim revoked/exp 过期）：**仍拒绝**，不因为默认开放放行明确撤权。
- `fastAuthorityStrict:true` 可恢复旧严格：stale 宽限 1500 ms、签名错/漂移即拒、必须五元组全等。
- 403 响应新增 `why` 与 `authorityState`（`FAST_AUTHORITY_MISSING / STALE / NOT_BOUND /
  BINDING_DRIFT / SIGNATURE_INVALID / FAST_LANE_REVOKED`），audit 保留 `fast-authority-*`
  事件；不包含任何票据值或密钥。下次真机若仍 403，看 `why`：`NOT_BOUND`=publisher 的行没有
  这台；`FAST_LANE_REVOKED`=ticket/token 过期或 claim revoked；`STALE/MISSING` 会放行。
- 本地回归：`bridge-fix-20261225.test.cjs` 的 advisory/drift/missing-authority HTTP 测试与
  `frame-plane.test.cjs` 的 opt-in strict 测试。

## 3. 背压旧帧堵死 / 切应用返回卡住

15:36 仍复发的剩余路径（已修）：

1. **旧流半开**：app 切后台后旧 TCP 连接没有立刻被 OS 报 close，返回时新的
   `GET /fast/stream` 撞到 `sess.fastStreamEnd` → 409 `STREAM_ALREADY_OPEN` 永远卡住。
   现在同一 session 新的 GET stream 会主动 `CLIENT_CLOSE` 结束/替换旧流，再走同票 resume：
   `session.open()` → `plane.requestKeyframe()` → `_requestSharedRefresh('fast-stream-resume')`；
   旧配方 `awaitingKeyframe` 失效，**只发新关键帧**。
2. **背压不恢复**：`res.write` 返回 false 后原来只等 `drain`，半开连接永不 drain。现在
   背压时 `sess.fastStreamBlocked=true`，`ensurePlane` 跳过 pushFrame（plane 只保留最新一帧，
   UI 不堆旧帧）；并起 `fastBackpressureResetMs`（默认 1500 ms，可设）定时器，超时
   `end('BACKPRESSURE_RESET')` 销毁旧响应 socket 丢弃排队旧帧，标 `fastLaneResumable=true`，
   下一次 GET stream 同票重新同步。`drain` 正常到达时清定时器并把 `plane.latest()` 最新帧发出。
3. 旧流在背压且被新连接替换/关闭时若仍有排队数据，`res.destroy()` 直接丢弃，不再
   flush 回客户端；这是“只留最新、返回关键帧重同步”，不是重放旧帧。
4. 快照兜底入口 `/session/:id/snapshot` 保留 429 snapshot-busy/refresh deadline 修复；
   `FAST_CLOSED` 响应仍 `fallback:'snapshot'`。没有把 screenshot 当直接视频。

本地回归：新增 backpressure 用例（写返回 false → 60ms 重置 → destroyed=true → 新 GET 200 →
awaitingKeyframe=true → 新关键帧出 frame → 旧流仍在时新 GET 也可 200 替换）；原 app-switch
resume 用例继续通过。

## 4. 本轮验证（全部本地隔离，不是东京真机）

- Node 全部桥+video：**209/209**（33s；含新增 default-open/advisory/backpressure 用例）。
- 非 node:test：dc-checks 46/46、g1 23/23、rework2 55/55、rework3 100/100、rework4 29/29、
  wiring 12/12、u6 12/12（用 `requireOpenAck:true` 等显式旧门 opt-in 保留原断言）。
- 15:35 本机恢复证据：服务 `Mesh Agent` Running，PID 6792 + 子 13020（2 进程），
  3 条 ESTABLISHED → 13.196.115.142:8443；LastBootUpTime 15:29:12。15:36 父线实测
  open live 双 HEALTHY、snapshot 1920x1080 fresh、mouse changed=true。**fast/open 本轮代码
  尚未在东京复测；真机 0/8 不变。**
- 仍未验证：东京 authority 文件实际状态、设置页/三端/API 的系统级全开（另个会话范围）、
  真实 1080p/背压恢复/长时流/五段网络计时、正式八门 0/8。

## 5. 父线验真顺序（本轮不执行）

审阅新 commit 后，先把 bridge-config 的 `controlEnabled/requireOpenAck/enforceWhitelist`
按站点定版设好（新默认已全开），按原方式只重启桥；让本地/手机分别测：无 ACK 自动 open
→ snapshot 1920x1080 → fast/open（expect 200）→ fast/stream（expect 200 NDJSON）→
fast/input 是否 host executed（缺宿主回执仍不是 200 executed）→ 切后台 10s 后返回
（应自动替换旧流并收到新关键帧）→ 背压慢读（应 1.5s 重置后可恢复，不永久卡）。若 fast
仍 403，请把响应 `why/authorityState`（新字段）与 `/status` 回传，不贴票值。回滚用行前备份与
e8de33b/ea26c99 文件；不动 main、不动 friends.html、不签名。
