# K2 服务端隔离接线准备（已接生产路径）

登记号：QFR-300-CODEX-K2-WIRING-20261212-001。

本目录提供显式实例化的服务端适配层和契约测试。没有 HTTP listener、
自动启动、生产路径、密钥读取、定时器或创建许可账本的逻辑；未改生产
路由、客户端或部署配置。**生产路径由 `../ext/k2-gateway.js` 承载**
（`/license/api/k2/authorize|session|reply`，须控制台会话），本目录
只做隔离适配层与契约，供父线验真后由 gateway 接线。

## 名额口径（2026-12-13 修正，34/35 → 35/35）

- 站长 2026-12-12 权益统一后，普通会员一密钥名额为 **2 台电脑＋2 台
  移动设备**（Android/iPhone/iPad 共 2），Pro 不限。本层不自行裁决
  名额——全部经真实许可核心 `evaluate`；原契约测试仍按旧口径
  「2 台电脑＋1 台移动」断言，与现行核心冲突导致 34/35。已修正测试与
  本文档为现行口径：pc 第三个、mobile 第三个均 G3，重复设备 slotAlready。
- 换绑替换（同类槽位最早绑定被替换）仍由许可核心的申诉路径承载，
  不经本层；本层 authorize 只回核心原判。

## 试用判据统一（2026-12-13，X2 第七轮 §2 末）

- 旧契约断言要求「72 小时结束前 1ms 网页放行」，与现行规则冲突，完整
  合同 36/37 且到点断言未执行。终审确认维持现行规则、不改产品：试用
  在期软件端允许、网页远控 G4 拒绝（网页须真实付费资格，试用与积分
  Pro 不赋予付费网页资格），72 小时到点后 G2；普通 2+2、Pro 不限不变。
- 已把该断言改到现行判据（在期软件 OK／网页 G4、到点网页与软件均
  G2），与 `../ext/test-trial-web-gate.js` 四断言同一口径；完整合同
  须 37/37。

## 已复用的真实实现

- `../ext/license-core.js`：唯一权益裁决，复用现有 `evaluate` 与
  `buildStatusView`，不从 UI 文案、价格、客户端会员标记或镜像猜测权限。
- `../friends/support/support.js`：知识库、会话上下文、本人状态查询、
  人工出口及 AI 降级分支原样复用，不另建第二套客服规则。
- `../friends/support/ai-channel.js`：由调用方显式注入的真实通道，负责主备、
  单飞队列、超时和错误裁剪。可以传 null，明确使用纯知识库模式。
- `../friends/support/support-store.js`：调用方提供 store；本层不指定目录。

契约测试使用真正许可核心／临时磁盘、真正客服引擎／存储和真正 AI 通道。
只有已认证身份解析与远端 AI HTTP transport 是合成注入；不连生产或真实模型，
不读真实凭据。故“真实实现闭环”不等于“真实外部 AI 服务联调已通过”。

## 内部调用契约

```js
const { createK2Wiring } = require('./server/k2-wiring');
const k2 = createK2Wiring({
  licenseCore, // 由现有唯一写者持有的实例；本层不另开许可文件
  store,       // 本包只验证临时目录，生产目录须另行定夺
  aiChannel,   // 显式构造；本层不猜密钥文件位置，不读环境变量
  resolvePrincipal: context => trustedSessionLookup(context), // 已认证服务器上下文
  clock: Date.now
});

const membership = await k2.authorize(context, {
  channel: 'software', deviceCode: 'device-code', platform: 'pc'
});
const opened = await k2.openSession(context, { channel: 'software' });
if (opened.ok) {
  const answer = await k2.reply(context, {
    sessionId: opened.sessionId, text: '怎么加好友'
  });
}
```

这里的 context 是认证层提供的服务器对象，不能将请求 body 当作它。
resolvePrincipal 返回 `{username}`，缺失、异常或非法身份均拒绝；本包不
替代实际认证／Cookie／CSRF／速率限制。示例不创建路由，不授权部署。

| 方法 | 输入／结果 | 边界 |
| --- | --- | --- |
| authorize | context + `{channel, deviceCode?, platform?}`；返回 available/allowed/code 与裁剪后的裁决 | channel 只认 software/web（QFClash 已全删）；可选设备两项必须同时存在、只用于 software；platform 只认 pc/mobile |
| openSession | context + `{channel}`；成功返回随机 sessionId 与 entitlement | 每次先问权益引擎；创建 user 会话并把身份／渠道写入 store；不接受硬件字段、不保存设备码 |
| reply | context + `{sessionId,text}`；成功返回 source、messages、当次 entitlement | 只认当前身份所属的 K2 会话；每次重新裁决，调用现有客服引擎；同会话并发返回 SESSION_BUSY |

`text` 为非空字符串，至多 2000 字符。请求体中的 username、allow、pro、
messages、reply.channel 等不能替换身份、权益结果、系统提示词或绑定渠道。
`source=ai` 只在全部消息都为真实通道成功回答时返回；`source=support` 表示
现有知识库／澄清／转人工路径，不把降级称为 AI 成功。

常见固定错误：UNAUTHENTICATED、BAD_REQUEST、SESSION_UNAVAILABLE、SESSION_BUSY、
ENTITLEMENT_UNAVAILABLE、SUPPORT_UNAVAILABLE。外部异常 message、请求头、
原始账本和密钥不进入这些错误。未知与他人会话统一返回 SESSION_UNAVAILABLE。
真正权益拒绝沿用 G1–G5、BAN_PERM、BAN_UNTIL、DEVICE_BANNED、DEVICE_REVIEW；
未知或矛盾裁决一律 available=false、allowed=false，不能默认为会员。

## 实现裁决登记

| 编号 | 裁决 | 理由 |
| --- | --- | --- |
| R1 | 单一引擎实例注入，不自行 createLicenseCore | 许可账本是单写者；不能另开第二实例争写，也不读取生产状态文件 |
| R2 | 仅 pc/mobile，不把 ios、android 等字符串直接传下去 | 现有核心把非 mobile 值视作 pc，直接传平台名会误占电脑槽；客户端平台映射留给后续入口，不猜测 |
| R3 | K2 会话入口按显式选择的现有 channel 的 allow 裁决，不增设 Pro／付费 AI 规则 | 这是隔离 K2 调用契约，不修改线上客服原来的匿名／免费策略；未来产品入口需另行确认渠道政策 |
| R4 | 未知、读错、缺身份与 shadow 中的拒绝都不提升为授权；不缓存上次 allow | 不把权限不确定当作已付费或已激活；登录后到期／封禁须影响下一条请求 |
| R5 | 复用现有知识库与 AI channel；禁用／无钥／队列满／主备失败时用原降级 | 避免重复实现价格／规则或把外部异常传给用户；强知识库命中和本人状态不经 AI 改写 |
| R6 | 会话绑定服务端身份＋渠道，旧／匿名会话不自动迁为 K2；并发同会话拒绝 | 避免跨账号历史与可变会话并发覆盖；不同会话仍由原 AI channel 单飞排队 |
| R7 | 冻结／申诉／积分等未接来源明确 available=false | 本包只获批权益和 AI 接线，不用空对象伪装其他数据源可用 |
| R8 | 只新增本目录，不改生产入口、依赖、workflow、默认配置 | 交付可供父线验真、选择后续入口，不擅自部署或合入 3.0 |

## 验证

从仓库根目录执行，Node 24，无新增依赖：

```sh
node --test --test-reporter=tap server/k2-wiring/test-contract.js
```

覆盖真实付费／未激活／试用边界／免费来源网页拒绝／封禁／名额、未知与读取
故障、身份与会话归属、逐次失效、AI 往返与历史、主备、超时、知识库与
无钥降级、本人状态掩码与不可读提示、重载持久化和同会话并发。

限制：没有真实认证系统、外部模型、生产路由、跨进程会话锁或生产压力验证。
同会话 active 集只在一个 adapter 实例内有效；未来多 worker 入口必须使用
共享锁或粘性路由并统一 AI 队列。本层没有 deadline/cancel request API，
沿用通道的超时契约；注入的 fetch 必须遵守 AbortSignal。
引擎 evaluate 可执行到期清理或设备占槽，authorize 不是纯只读函数，须在
真实权益单写者所在进程调用。对客户端只能暴露裁剪响应，不能暴露 core/store。

生产接入前仍须另行完成认证层、channel 对照、路由与速率限制、生产存储／
并发方案、真实 AI 配置与凭据注入及端到端验收；本包不执行这些上线动作。

本包实测：新契约 35/35；连同原账本读取、福利、设备槽位、AI channel 的
相关套件为 67/67，无 skip。另行试跑旧 `support/test-support.js` 在“密码不对
核对失败且给通用指引”处失败；固定原始集成基线复跑的输出逐字节相同，
此脚本的匿名验密／文案失败不由 K2 引入，也未在本包修改或隐藏。