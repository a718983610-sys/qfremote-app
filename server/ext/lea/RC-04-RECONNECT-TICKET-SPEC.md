# RC-04：断线重连票据规范（v1）

> **存档注记（2026-12-13）**：本文档于 2026-12-13 依既有实现补齐存档，非新契约；
> 与实现不一致时以实现为准并登记差异。补齐依据（分支
> `ci/parent-integration10-20261213`，HEAD `69a8eba`）：
> `server/ext/lea/lea-core.js` RC-04 段（约 2041 行起，含常量、台账、签发／核验／作废）、
> `server/ext/lea/lea-routes.js` 的 `/api/lea/v1/reconnect/issue` 与 `/resume` 路由、
> `windows/reconnect-ticket.js`（客户端存储与恢复口径）及
> `windows/reconnect-policy.js` 的失败分类。章节编号对齐代码注释引用的
> §1／§1.1／§1.2／§2／§3.1／§3.2／§3.3／§4／§5.1／§5.2／§7；实现里没有的
> 明确标「未实现」，不凭空补契约。

## 0. 概述

断线重连票据是一张服务端 Ed25519 签名的单次性 bearer 票据：客户端在会话
正常时申领并只存内存，掉线后凭票据向服务端恢复会话身份（核验＋消费），
免去完整重新登录。票据绑定账号、设备、API Key、绑定代次（binding_epoch）、
授权代次（grant_epoch）与客户端会话（session_id）；任一绑定关系变化，
旧票据即失效（§4）。

实现分布：

| 侧 | 文件 | 职责 |
|---|---|---|
| 服务端核心 | `server/ext/lea/lea-core.js` | 签发 `issueReconnectTicket`、核验＋消费 `verifyReconnectTicket`、作废 `voidReconnectTickets`、规范串与签名、台账 |
| 服务端路由 | `server/ext/lea/lea-routes.js` | `POST /api/lea/v1/reconnect/issue`、`POST /api/lea/v1/reconnect/resume` |
| Windows 客户端 | `windows/reconnect-ticket.js` | 票据形状校验、内存存储、滚动续领、凭票恢复、失败分类接线 |
| Windows 策略 | `windows/reconnect-policy.js` | 重试上限／退避／凭据类错误码分类（`classifyTicketFailure`） |

## 1. 票据格式

票据是一个 JSON 对象，恰好 10 个字段，缺一不可，顶层未知字段一律拒绝
（服务端核验第 1 步与客户端 `validateTicket` 同口径）：

| 字段 | 类型 | 约束 |
|---|---|---|
| `account_id` | string | 非空、UTF-8 1..127 字节、无控制字符（U+0000–U+001F、U+007F） |
| `device_id` | string | 同上；只用裸形（不带 `node//` 前缀，见下） |
| `api_key_id` | string | `^k_[a-z0-9]{10}$` |
| `binding_epoch` | integer | 安全整数、≥ 0 |
| `grant_epoch` | integer | 安全整数、≥ 0 |
| `resume_id` | string | `^resume-[0-9a-f]{16}$`（服务端 `crypto.randomBytes(8)` 的 hex） |
| `session_id` | string | `^sess-[0-9a-f]{16}$`（客户端登录时生成，见 §5.1） |
| `issued_at` | integer | 安全整数、≥ 0，Unix 秒 |
| `expires_at` | integer | 安全整数、≥ 0，Unix 秒；`expires_at - issued_at` 恰为 300（§2） |
| `ticket_signature` | string | Ed25519 签名的 base64；解码后恰 64 字节（客户端形状校验含此项） |

补充口径（均已实现）：

- **设备 id 裸形**：票据内 `device_id` 只用裸形。调用方传全形
  `node//…`（MeshCentral 原始 `_id` 等）时，客户端申领前与服务端签发前
  都只去一层 `node//` 前缀归一（`bareNodeId`，客户端／服务端同口径），
  全形与裸形视为同一设备；回票比对亦按裸形。
- **epochs 来源**：`binding_epoch`／`grant_epoch` 取签发时全量准入
  `admit()` 已验证的值，不取调用方传值（§3.1）。
- **单次性保护的对象**（2026-11-15 定夺 A）：单次性保护的是「一张票据
  只认一次」。同一 `session_id` 在票据消费／过期后，仍可凭仍在效的
  Key 重新签发新票据恢复（恢复成功后即为同 session 再领一张，§5.1）；
  旧票据消费后即作废（台账 `consumed_at` 非空）。旧口径「同一
  session_id 过期／消费后不得凭另一张票据恢复」已废止。
- **同 session 只留最新**：签发新票时，同 `(account, device, session)`
  的旧未消费票据原子作废（§3.1 第 3 条）；旧口径「同 session 最多 3 张、
  超了删最旧」已废止，不再另设张数上限（堆积由 5 秒签发限流＋300 秒
  过期清理封顶）。

### 1.1 存储口径

- **客户端只存内存**：票据只存客户端模块闭包变量，永不写进可同步的
  配置文件（不进 `qf-settings.json`／账号设置）、永不随诊断日志外发。
  日志只记 `resume_id` 前 8 位 hex 与 `api_key_id`（`describeForLog`），
  绝不记票据全文与 `ticket_signature`。登出／强制下线／新登录会话时
  票据、session_id、续领定时器全部清掉，票据不跨账号、不跨登录会话复用。
- **服务端只存哈希台账**：台账文件 `reconnect-tickets.json`（LEA 数据
  目录下，原子 tmp+rename 写、权限 0600）以票据规范 JSON（§1.2）的
  SHA-256 hex 为键，只存元数据：`account_id`、`device_id`、`api_key_id`、
  `binding_epoch`、`grant_epoch`、`resume_id_hash`（`resume_id` 的
  SHA-256，不存明文）、`session_id`、`issued_at`、`expires_at`、
  `created_at`（毫秒）、`consumed_at`（毫秒或 null）、`voided_at`
  （毫秒或 null）。票据明文只在 issue 响应里出现一次，永不落盘、
  永不进日志（服务端日志／审计同样只记 `resume_id` 前 8 位 hex 与
  `api_key_id` 等元数据）。

### 1.2 规范串与签名

签名输入是以下 10 行以 `\n` 连接的 UTF-8 文本（`ticket_signature`
本身不进规范串）：

```
qfr-lea-reconnect-v1
<account_id>
<device_id>
<api_key_id>
<binding_epoch>
<grant_epoch>
<resume_id>
<session_id>
<issued_at>
<expires_at>
```

- 版本串写死 `qfr-lea-reconnect-v1`，与 LEA 其他信封／票据规范串隔离。
- 整数按十进制字符串拼接；字段形状不合法（id 字段超长／含控制字符、
  `api_key_id`／`resume_id`／`session_id` 格式不符、数值非安全整数或
  为负）时规范串构造直接抛错。
- 签名算法 Ed25519（`crypto.sign(null, …)`），签名值以 base64 写入
  `ticket_signature`。验签用服务端签名公钥（JWK OKP/Ed25519 构造）。
- **签名能力须为 real**：服务端签名模式不是 `real`（`disabled`／
  `placeholder-ephemeral`）时拒绝签发，抛 `QFR_SIGNING_NOT_REAL`
  （路由层回 HTTP 503），不得签不可验票据。
- **台账键的规范 JSON**：固定字段顺序
  `account_id, device_id, api_key_id, binding_epoch, grant_epoch,
  resume_id, session_id, issued_at, expires_at, ticket_signature`
  的 `JSON.stringify` 结果取 SHA-256。核验时按字段重建，不按请求原文
  哈希，故客户端字段顺序不同不影响查表。
- **客户端不验签**：Windows 客户端只做形状校验（§1），不验 Ed25519
  签名；签名核验在服务端核验时做（§3.2 第 2 步），设备端只认签名信封。

## 2. 有效期

- TTL 写死 **300 秒**：`expires_at = issued_at + 300`，客户端不得指定
  TTL，签发请求里也没有 TTL 参数。核验与客户端形状校验都要求
  `expires_at - issued_at` 恰为 300，否则 `QFR_TICKET_INVALID`。
- 过期判定：`now > expires_at`（Unix 秒）即过期。客户端本地已过期时
  不发请求，直接按 `QFR_TICKET_EXPIRED` 丢弃票据、走完整登录。
- 时钟偏差：核验时若 `now < issued_at - 60`（签发时间在未来超过
  60 秒），按 `QFR_TICKET_INVALID` 拒绝。过期方向不设宽限。
- 已消费／已作废台账条目在过期前必须保留（见 §3.2／§4），过期后由
  prune 清理：签发路径写盘前先清已过期条目，台账不无限膨胀。

## 3. 服务端流程

错误体统一为 `{ ok:false, code, msg }`（`lea-routes.js` 的 `fail()`）。

### 3.1 签发：`POST /api/lea/v1/reconnect/issue`

请求体：`{ device_id, session_id }`（`device_id` 可传全形，服务端归一
为裸形；缺任一字段回 HTTP 400 `QFR_VALIDATION`；请求体过大回 400）。

鉴权（二选一，Bearer 优先）：

1. 带 `Authorization: Bearer <LEA Key>`：以该 Key 鉴权，`account_id`／
   `key_id` 取鉴权 Key 本身，不得代他人签发。此路径不强制防重放头
   （`X-QFR-Timestamp`／Nonce）：签发本身有 5 秒限流且签发即作废同
   session 旧票，重放签发请求只会再得一张新票据，不扩大授权。
   **已出示 Bearer 但无效时不回落到控制台会话**，直接 401 fail-closed。
2. 无 Authorization 头：接受有效控制台会话。Key 的确定方式：取该账号
   在该设备上（`device_scope` 裸形一致）最近创建的在用 Key；无在用
   Key 回 HTTP 403 `QFR_LEA_NOT_BOUND`；多张取最新一张，取哪张记审计
   `key_selection`（`bearer`／`console-auto-latest`），不静默。

签发前置（`issueReconnectTicket`，任一失败即抛错、不签发）：

1. 入参形状：`account_id`／`device_id` 非空且合 id 字段约束，
   `key_id` 合 `^k_[a-z0-9]{10}$`，`session_id` 合
   `^sess-[0-9a-f]{16}$`，否则 `QFR_VALIDATION`（HTTP 400）。
2. Key 归属与状态：Key 不存在或不属该账号、或 Key 非 active（吊销／
   过期）→ `QFR_API_KEY_REVOKED`（HTTP 401）。
3. 全量准入：以 `sys.ping` 准入跑 `admit()`（绑定 ACTIVE、epochs
   一致、授权在效、白名单在内）；失败码／HTTP 状态原样透传（缺省 403）。
   票据的 epochs 取准入已验证的值。
4. 签名能力须为 real，否则 `QFR_SIGNING_NOT_REAL`（HTTP 503，§1.2）。
5. **5 秒签发限流**：同 `(account, device)` 尚有未消费、未作废、未过期
   的票据且距其 `created_at` 不足 5000 毫秒 → `QFR_RATE_LIMITED`
   （HTTP 429）。客户端侧同样自限：同设备两次申领最小间隔 5 秒，且
   只在收到服务端响应后才记时间戳（网络失败不消耗窗口）。
6. **同 session 只留最新**：签发新票时，同 `(account, device, session)`
   的旧未消费票据原子作废（置 `voided_at` 保留条目，语义见 §4），
   不提前删条目。

成功：HTTP 200 **直接返回票据 JSON 全文**（顶层 10 字段，不包
`{ ok, ticket }` 壳；客户端按顶层 10 字段校验）。台账条目在返回前
落盘；审计事件 `lea-reconnect-issued`（记账号、设备、key_id、
`key_selection`、`resume_id` 前 8 位、session_id、epochs、expires_at）。

### 3.2 核验＋消费：`verifyReconnectTicket`

原子：验过即消费。顺序即下列顺序，任一步失败即拒绝且**不消费**
（失败不消耗单次机会）；过期／已消费／epochs 不等是终态失败，重试
同样失败。全程同步、无 await——单 Node 进程事件循环内读-改-写不
交错，并发 resume 只有一个能看到 `consumed_at` 为空（生产只起一个
实例、无多进程共享同一数据目录，此为既有台账同款口径）。

1. **形状**：对象、10 字段齐全、类型正确、未知字段拒绝、id 字段合
   约束、三类 id 格式合 §1、数值非负安全整数、TTL 恰 300。
   不合 → `QFR_TICKET_INVALID`。
2. **签名**：按 §1.2 重建规范串做 Ed25519 验签。失败 →
   `QFR_TICKET_INVALID`。
3. **台账查表**：按票据规范 JSON 的 SHA-256 查台账。查无：若票据自身
   已过期（签名已验过，伪造票据到不了此步）报 `QFR_TICKET_EXPIRED`，
   否则 `QFR_TICKET_INVALID`（非本服务端签发或台账已清）。查到后条目
   须与票据逐项一致（账号、设备裸形、key_id、session_id、两 epochs、
   `resume_id_hash`、issued/expires），不一致 → `QFR_TICKET_INVALID`。
4. **单次性**：`consumed_at` 非空 → `QFR_TICKET_REUSED`（重放拒绝）。
5. **有效期**：`now > expires_at` → `QFR_TICKET_EXPIRED`；
   `now < issued_at - 60` → `QFR_TICKET_INVALID`（§2）。
6. **吊销语义**（§4）：实时状态依次核验——Key 须存在且 active，否则
   `QFR_API_KEY_REVOKED`；绑定须存在、ACTIVE、账号一致且
   `binding_epoch` 一致，否则 `QFR_BINDING_CHANGED`；授权须存在、
   未撤销、scope 为 `muse.execute` 且 `grant_epoch` 一致，否则
   `QFR_GRANT_REVOKED`。实时状态全通过但 `voided_at` 非空仍拒绝
   （`QFR_TICKET_INVALID`，fail-closed 兜底，见 §4）。
7. **消费**：先写 `consumed_at` 落盘再返回（落盘后抛错也不回滚消费，
   调用方须重新签发）；同时作废同 `(account, device, session)` 其余
   未消费票据（置 `voided_at`），关闭旧票在 300 秒内仍可恢复同一会话
   的窗口。审计事件 `lea-reconnect-consumed`。返回
   `{ ok, account_id, device_id（裸形）, api_key_id, session_id,
   binding_epoch, grant_epoch }`。

### 3.3 恢复端点：`POST /api/lea/v1/reconnect/resume`

- 请求体即票据 JSON 全文，**不走 Bearer**——票据本身就是 bearer。
  请求体过大回 HTTP 400 `QFR_VALIDATION`。
- 成功：HTTP 200 返回
  `{ ok:true, session_id, device_id, binding_epoch, grant_epoch }`。
- 失败码与 HTTP 状态：`QFR_TICKET_INVALID`／`QFR_TICKET_REUSED`／
  `QFR_TICKET_EXPIRED`／`QFR_API_KEY_REVOKED` → 401；
  `QFR_GRANT_REVOKED` → 403；`QFR_BINDING_CHANGED` → 409；
  `QFR_VALIDATION` → 400。
- **本端点不下发 `sys.handshake`**：只做票据核验＋返回 epochs。握手
  重建在下一次业务下发时由 `ensureHandshake` 按核验返回的 epochs 做
  （设备可能离线，当即下发必失败）。画面恢复由各端渲染层处理（§7）。

## 4. 吊销与作废语义

作废方式（实现取舍）：**只置 `voided_at`（毫秒）保留条目**，不删条目
（删条目会丢具体吊销码、核验变 `QFR_TICKET_INVALID`），也不置
`consumed_at`（会错报 `QFR_TICKET_REUSED`）。核验时实时状态失败优先
报具体码（第 6 步的 Key／绑定／授权三码）；实时状态全通过但
`voided_at` 非空仍拒绝（`QFR_TICKET_INVALID`）——为未来「只作废票据、
不改 Key／绑定／授权」的作废原因 fail-closed 兜底。作废条目过期后由
prune 随过期一并清理；提前删条目会让未过期作废票错报 INVALID 而非
吊销码，故不提前删。

`voidReconnectTickets(filter, reason)` 按 `keyIds`／`deviceId`（裸形
归一）／`accountId` 任一命中作废未消费、未作废的票据，返回作废张数；
有作废时落盘并记审计 `lea-reconnect-voided`（reason、张数、key_ids、
device_id、account_id，不记票据内容）。既有调用点（reason）：

| 触发 | filter | reason |
|---|---|---|
| 吊销单个 Key | 该 key_id | `key-revoked` |
| 一键吊销全部 Key | 被吊销 key_ids | `revoke-all` |
| 自助绑定吊销全部 | 被吊销 key_ids | `self-bind-revoke-all` |
| 卸载注销设备 | deviceId | `deregister` |
| 授权撤销 | 该账号在用 key_ids | `grant-revoked` |
| 换绑 | 被吊销旧 key_ids | `rebind` |
| 绑定代次变化（换账号／同账号 epoch 前进） | deviceId | `binding-epoch-changed` |

另有两处同语义的内联作废（不经 `voidReconnectTickets`、不单独记
voided 审计）：签发时作废同 session 旧票（§3.1 第 6 条）、消费成功时
作废同 session 其余未消费票（§3.2 第 7 步）。作废调用失败被调用方
吞掉（try/catch）时，核验第 6 步的实时状态核验仍兜底拒绝。

客户端侧补充：客户端不验签、只认签名信封（§1.2）；收到凭据类失败
即丢弃手中票据（§5.2）。

## 5. 客户端流程（Windows）

### 5.1 申领／滚动续领／内存存储

- 登录成功 → `startSession()` 生成新 `session_id`
  （`sess-` + 8 字节随机 hex）→ `issue()` 申领一张票据。申领请求
  `POST /api/lea/v1/reconnect/issue`，体 `{ device_id（裸形）,
  session_id }`，经带控制台会话 cookie 的请求通道发出（亦可走
  Bearer，见 §3.1）。
- 回票先过形状校验（§1，含签名 base64 解码恰 64 字节、TTL 恰 300）；
  形状非法按 fail-closed 丢弃、不存不认；`session_id`／`device_id`
  （裸形比）与申领不一致同样丢弃。两类都按凭据类失败回报
  （`QFR_TICKET_INVALID`）。
- **滚动续领**：到期前 **60 秒**自动续领；新票据到手即替换内存旧票据，
  客户端只认最新一张，旧票据作废是服务端 §3.1 的事。续领遇网络类
  失败（network／unavailable／unknown）且距到期仍有余量（> 65 秒）
  时 30 秒后重试一次；遇凭据类失败丢票据、停滚，会话继续走点击重连。
- 申领自限：已有申领在途时拒绝并发申领（`busy`）；距上次收到响应
  不足 5 秒拒绝（`rate-limited`，与服务端 5 秒限流对齐）；无 session
  或无 device_id 直接回报，不发请求。
- 输入短路：Electron 外壳不向页面注入鼠标／按键／剪贴板输入，唯一
  动作就是点「连接」按钮本身，无输入队列可丢弃、无补发风险；本层
  不缓存任何输入。

### 5.2 恢复流程与失败分类

掉线时 watchdog 的 `onBeforeReconnect` 调 `attemptResume()`：无可用
票据时先试领一张（控制台会话仍在时可领），再凭票据
`POST /api/lea/v1/reconnect/resume`（体即票据全文）。成功即消费：
内存票据立即丢弃、永不重发；回包 `session_id` 与本地不一致按凭据类
丢弃。票据恢复成功后桌面会话仍须点「连接」按钮重连（画面恢复由
渲染层处理，§7）；恢复成功后由调用方经 `onRecovered` 为同一
session 续领新票据。

失败分类（`classifyTicketFailure(status, code)`，只认错误体 `code`
字段、不猜 `msg` 文案；已知凭据码优先于状态码）：

| kind | 判定 | 客户端处置 |
|---|---|---|
| `credential` | code ∈ {`QFR_API_KEY_REVOKED`, `QFR_TICKET_REUSED`, `QFR_TICKET_EXPIRED`, `QFR_TICKET_INVALID`, `QFR_BINDING_CHANGED`, `QFR_GRANT_REVOKED`, `QFR_SCOPE_DENIED`, `QFR_LEA_NOT_BOUND`}，或无已知码的 HTTP 401／403／409（fail-closed） | 立即停：丢弃票据、不再试同一张票据，调用方停手走完整登录 |
| `network` | HTTP 0（超时／断网）／429／500／502／503，或请求抛错 | 票据未被消费、保留，走原有点「连接」按钮的重连循环 |
| `unavailable` | HTTP 404（端点不存在） | 不丢票据、不停手，只走点击重连 |
| `unknown` | 其余 | 票据保留；按单次试探处理，不无限刷 |

重试节奏不在票据层：重试上限 5 次、间隔 ≥5 秒、退避 5s→10s→20s→30s
封顶、凭据类立即停，由 watchdog + `reconnect-policy.js` 管；票据层
只在每次重试点击前做一次恢复尝试并回报 verdict（proceed／stop），
不自己数次数、不自己退避。退避最坏 5+10+20+30+30=95 秒，仍在
300 秒票据窗口内（旧建议「5 秒固定间隔、不做指数退避」未采用，
服务端亦不限制客户端重试间隔）。

## 6. 审计事件一览

| 事件 | 时机 | 关键字段 |
|---|---|---|
| `lea-reconnect-issued` | 签发成功 | account_id、device_id、api_key_id、key_selection、resume_prefix（前 8 位）、session_id、binding_epoch、grant_epoch、expires_at |
| `lea-reconnect-consumed` | 核验消费成功 | account_id、device_id、api_key_id、resume_prefix、session_id、binding_epoch、grant_epoch |
| `lea-reconnect-voided` | `voidReconnectTickets` 作废 ≥1 张 | reason、voided_count、api_key_ids、device_id、account_id |

三者均不记票据全文、签名或 `resume_id` 全文。

## 7. 未实现／后续项

以下为注释曾提及但既有实现**未实现**的事项，本文档不将其写成契约：

- **resume 当即完成握手重建：未实现。** `/resume` 不下发
  `sys.handshake`，握手在下一次业务下发时由 `ensureHandshake` 按
  返回的 epochs 重建（§3.3）。
- **画面恢复：不在本规范实现内。** 票据恢复成功后仍须点「连接」
  按钮重连，画面恢复由各端渲染层处理。
- **客户端验签：未实现。** Windows 客户端只做形状校验，签名核验只在
  服务端（§1.2）。
- **同 session 3 张上限：已废止**（改为只留最新，§1／§3.1），不是
  待实现项。
- 其他端（网页／安卓／iOS）是否实现本票据层，不在本文档补齐依据
  范围内，未核实，不作断言。
