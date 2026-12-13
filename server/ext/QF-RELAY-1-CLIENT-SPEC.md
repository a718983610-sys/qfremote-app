# QF-RELAY-1：中继宣告与选路客户端协议规范（v1）

> **存档注记（2026-12-13）**：本文档于 2026-12-13 依既有实现补齐存档，非新契约；
> 与实现不一致时以实现为准并登记差异。补齐依据（分支
> `ci/parent-integration10-20261213`，HEAD `69a8eba`）：
> `server/ext/relay-core.js` 全文、`windows/qf-relay.js`（文件头与实现）、
> `server/ext/server.js` 约 2945 行的宣告端点。章节编号对齐代码注释引用的
> §1／§2／§2.2／§2.3／§3／§4.1；实现里没有的明确标「未实现」，不凭空补契约。

## 0. 概述

QF-RELAY-1（RC-07）是中继宣告与选路协议：服务端宣告可用中继白名单，
客户端只许连接宣告列表内的中继，并按 tier 三级回退选路；全部候选
耗尽时进降级态。思路来源为 RustDesk `rendezvous_mediator.rs`
（宣告上限 32 条、TTL 600 秒、三级回退、在途上限），只学思路、
不复用代码（AGPL）。

实现分布：

| 侧 | 文件 | 职责 |
|---|---|---|
| 服务端纯函数 | `server/ext/relay-core.js` | `announceRelays`（宣告）、`isAllowedRelay`（白名单）、`pickRelay`（选路）；无 IO、无状态 |
| 服务端端点 | `server/ext/server.js`（约 2945 行） | `GET /license/api/relays` |
| Windows 客户端 | `windows/qf-relay.js` | 上述纯函数的本地移植（排序、默认值、降级原因枚举与服务端一致）＋取表／拨号循环／降级态 |

常量（服务端与客户端一致）：

| 常量 | 值 | 含义 |
|---|---|---|
| `MAX_RELAYS` | 32 | 宣告列表上限条数 |
| `DEFAULT_TTL_SEC` | 600 | 条目 `ttlSec` 缺省值（秒） |
| `DEFAULT_MAX_INFLIGHT_PER_TIER` | 8 | 每级在途建连上限缺省值 |

URL 归一（两端同口径）：只接受 `http:`／`https:`；路径补尾随 `/`；
归一结果为 `origin + pathname`，查询串与片段不保留。无法解析或协议
不符即视为非法 URL。

## 1. 宣告端点

```
GET /license/api/relays
```

- 鉴权：位于 `server.js` 的 `/license/api/*` 控制台会话门之后，须带
  有效控制台会话；无会话回 HTTP 401
  `{ ok:false, code:'UNAUTHORIZED', msg:'登录已过期，请重新登录后再试。' }`。
- L5 模块未加载时回 HTTP 503
  `{ ok:false, code:'L5_UNAVAILABLE', msg:'画面与传输模块未加载。' }`
  （`l5Guard`）。客户端将此识别为 `unavailable`（见 §2.2）。
- 成功：HTTP 200，`{ ok:true, relays:[ … ] }`。每条宣告字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 中继 id，非空（服务端 trim 后截断至 80 字符） |
| `url` | string | 归一后的中继地址（origin + 以 `/` 结尾的路径） |
| `tier` | number | 1／2／3，其余值条目不宣告 |
| `priority` | number | 同级优先级，数值大者先；非有限数时缺省 100 |
| `ttlSec` | number | 条目有效秒数；配置值 ≤0 或缺失时缺省 600 |
| `issuedAt` | number | 宣告生成时刻，Unix 毫秒（同一响应内各条相同） |

宣告生成（`announceRelays(config, origin)`）：

1. 读服务端配置 `config.relays` 数组（经 `lic.readConfig()`），逐条
   清洗：非对象、`id` 为空、URL 非法、`tier` 不在 {1,2,3} 的条目
   跳过；同 `id` 只留第一条；最多 32 条。
2. **未配置时只宣告一条 tier-1**：`id:'qfremote-primary'`，URL 为
   请求 origin 派生的本源 `/console-engine/`（origin 由
   `x-forwarded-host` 或 `host` 头拼 `https://` 得到，不写死域名／IP），
   `priority:100`，`ttlSec:600`。若连 origin 都派生不出（无 host），
   宣告为空列表。
3. 排序：`tier` 升序 → `priority` 降序 → `id` 字典序。

客户端取表（`fetchList`）：请求失败、非 200、`ok` 非 true 或
`relays` 非数组 → 取表失败（`network`／`unknown`／`unavailable`，
见 §2.2）；拿到列表后按同一清洗口径再清洗一遍（tier 只接受 1/2/3、
无 id／URL 非法跳过、同 id 只留第一条、上限 32、同样排序）。清洗后
为空 → `empty-list` 失败。**列表为空或请求失败一律不建连，界面报错，
不得用硬编码地址兜底。**

列表有效期：条目过期时刻为 `issuedAt + ttlSec*1000`；过期后须重新
取表，不得用过期列表建连。客户端本地过期判定取列表内**最小**
`ttlSec` 与最小 `issuedAt`（最保守：任一条目过期即整表重取；服务端
逐条 `ttlSec` 可能不同，取最小值永不超期使用）。未取表或空列表
视为已过期。

宣告列表没有每中继健康度／延迟字段，客户端不得按延迟自选排序；
排序只按 tier → priority → id。

## 2. 三级回退与在途上限

### 2.1 选路（`pickRelay`）

输入：宣告列表、已失败 id 集合 `failedIds`、各 tier 在途数
`inFlightByTier`、每级在途上限（缺省 8）。

1. 剔除已失败 id 后按 tier 升序 → priority 降序 → id 字典序排序。
2. 依次看候选：其 tier 在途数已达上限的，跳过该候选（**不算失败、
   不进 `failedIds`**，只是本轮不选）。
3. 选中第一条可用候选，返回 `{ relay, tier, reason }`，`reason` 为
   `primary`（尚无失败）或 `fallback-after-failure`（已有失败后回退）。
4. 无候选可选时返回降级结果
   `{ relay:null, tier:0, degraded:true, reason }`：仍有未失败候选但
   全部因在途已满被跳过 → `tier-inflight-full`；候选已全部失败／
   列表为空 → `all-tiers-exhausted`。

即三级回退：tier-1 候选逐条试，耗尽进 tier-2，再耗尽进 tier-3，
三级耗尽进降级态（§2.3）。失败过的 id 在本轮选路内不再重试。

### 2.2 客户端选路循环（`selectRelay`）

拨号动作由调用方注入 `dialFn(relay, dialUrl) => Promise<boolean>`
（本协议只定选路与白名单，不定拨号本身的传输实现）。

1. 取表：列表未过期用缓存，过期／无表则重新 `GET /license/api/relays`
   （§1）。取表失败（`network`／`unknown`／`unavailable`／
   `empty-list`）→ 不建连、进降级态（`all-tiers-exhausted`），
   界面报错「中继列表不可用，无法建立连接」，不用硬编码地址兜底。
2. 选候选（§2.1）；无候选 → 降级态（§2.3），回报
   「中继全部不可用，已保留现有会话」。
3. 拨号前对候选 URL 做白名单校验（§3）。列表内条目却通不过白名单
   （服务端列表自不一致，理论上不应发生）按「该条不可用」处理：
   记诊断日志、id 进 `failedIds`、试下一条——这与伪造地址不同
   （伪造地址来自列表外渠道，见 §3，永不进 `failedIds`）。
4. 拨号：在途计数 +1 后调 `dialFn`，结束在途 −1。成功即返回
   `{ ok:true, relay, tier, reason }` 并清降级原因；失败（超时／
   拒绝／不可达／`dialFn` 抛错）→ id 进 `failedIds`、记诊断日志、
   回到第 2 步选下一条。

在途计数由客户端维护（`markDialStart`／`markDialEnd`，只认 tier
1/2/3，结束时不减到负数）；拨号失败才把 id 记入 `failedIds`，
成功不清既有 `failedIds`（清理由降级重试入口做，§2.3）。

### 2.3 降级态

三级耗尽（或取表失败）进降级态：

- **只保留已建会话＋文件暂存通道，不新开桌面会话**
  （`canStartNewSession:false`）。
- UI 须明确显示降级态并提供「重试」入口，文案口径为
  「中继全部不可用，已保留现有会话」；UI 状态只报列表里实际宣告的
  tier 分布（`tiersAnnounced`），不宣称已部署多级中继（§4.1）。
- 重试＝清空 `failedIds`、在途计数归零、丢弃缓存列表、重新取宣告
  列表、重走选路（`retry(dialFn)`）。**不得无间隔自动循环重试**——
  重试只在显式调用（用户点「重试」）时跑。
- 降级原因枚举：`all-tiers-exhausted`／`tier-inflight-full`（§2.1）。

## 3. 白名单校验

建连前必调 `isAllowedRelay(url, list)`（服务端与客户端同款逻辑）：

- 只接受 `http:`／`https:` URL（归一口径见 §0）。
- 放行条件：与列表中某一条目 **origin 相等**，且目标路径以该条目
  路径为前缀（路径均已补尾随 `/`，故 `/console-engine/` 放行其下
  子路径，不放行 `/console-engineX/`）。
- **空列表一律拒绝**（空列表 ≠ 全部放行）；列表非数组、目标 URL
  非法同样拒绝。

伪造中继（目标地址不在宣告列表内，客户端 `checkDialUrl`）：

- 拒绝拨号，不发任何建连包；回报
  `{ ok:false, kind:'forged', code:'RELAY_NOT_ANNOUNCED',
  message:'该中继不在服务端宣告列表内，已拒绝连接' }`。
- 界面提示「该中继不在服务端宣告列表内，已拒绝连接」。
- 记本地诊断日志，只记 URL 与时间，不记密钥／会话口令。
- 不当作可重试的普通失败、**不加入 `failedIds`**；继续选下一条
  列表内中继，无候选则进降级态。
- 尚无宣告列表时校验同样拒绝（`kind:'no-list'`，同码
  `RELAY_NOT_ANNOUNCED`）。

## 4. 边界与未实现

### 4.1 诚实边界：tier-2/3 真实主机不存在

**tier-2/3 真实备用中继主机目前不存在**：tier-2/3 是策略位＋选路
逻辑先行。未配置时服务端只宣告本源一条 tier-1（§1）；待有备用主机
时在服务端配置 `relays` 里加一条即生效，不改代码。客户端不在 UI
文案里宣称「已部署多级中继」，只报实际宣告的 tier 分布。

### 4.2 其他未实现／不做的事

- **UDP 打洞／TCP 打洞：未实现。** 本协议只实现宣告、白名单与
  tier 回退选路；来源思路中的打洞分级不在既有实现内，拨号传输由
  调用方 `dialFn` 注入，不在本规范定义。
- **nginx 层动态白名单：不做。** nginx 只有静态 upstream，白名单
  校验在客户端建连前做（§3）。
- **MeshCentral `meshrelay.js`：不改**（上游，不在本仓库树内）。
- **中继健康度／延迟宣告与按延迟选路：未实现**（§1），客户端不得
  自行按延迟排序。
- **自动重试：未实现且禁止无间隔自动循环**（§2.3），降级后只等
  显式重试。
- 其他端（网页／安卓／iOS）是否实现本协议，不在本文档补齐依据
  范围内，未核实，不作断言。
