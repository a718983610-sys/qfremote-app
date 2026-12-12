> **订正副本（2026-11-22，O-01 线）**：本文件为 `business/A-G4-SPLIT.md` 的订正副本，原文一字未动（原文 SHA-256 见本线更正记录）；仅订正两处计数笔误（原 L14“共 16 子项”→“共 21 子项”；原 L64 辅归属汇总计数），其余内容与原文逐字节一致。本副本不替代原文，原文的正式订正须由责任人另行落到原文上。
> 
# A-G4 安全逐项拆分表（后端／安全线提案，待 QA 复核、审批后生效）

- 日期：2026-11-20
- 依据：门禁统一映射表草案 `~/workspace/qfremote/website-rebuild-20261120/v3-stage1/GATE-MAPPING.md`（草案待批）；V3.0 九道门禁（G1–G9）为准；验收规范六类门禁 A-G1–A-G6 仅作交叉引用
- 任务书要求：A-G4 安全逐项拆分清单由后端／安全线列出，QA 复核，审批后生效
- 状态：**提案，非定稿**。本表获批前，第一阶段只做事实审计，不做任何一门的通过／不通过判定
- 前缀纪律：执行中一律用 V3-Gn 作为门禁判定编号；无前缀的“Gn”引用视为无效
- 证据基准：RC 树 `~/workspace/qfremote/a16-s2-20261118/phase-2-closeout/wt-merge-20261119/`，HEAD `e2f64258ea45de8cc78dda8ee96dcba6e7c23639`

## 拆分原则

1. V3.0 九道无独立安全门，A-G4 **不可整体并入某一门**，必须逐项拆分。
2. 归属按“该子项主要证明什么”定：以访问控制、安全头、失败处理、敏感数据保护为主的进 **V3-G8 性能安全（主）**；以购买、权益、密钥发放、商业规则执行为主的进 **V3-G6 商业规则（辅）**；一项只记一个主归属，另一门记为辅（交叉引用），不双重判定。
3. 验收规范 A-G4 原文：“身份验证、权限隔离、密钥保护、敏感操作正确”。以下按该四组逐项拆分，共 21 子项。

## 拆分表

### A-G4.1 身份验证（Authentication）

| 子项 | 内容 | RC 证据位置 | 主归属 | 辅归属 | 归属理由 |
|---|---|---|---|---|---|
| A-G4.1a | 控制台登录门：密码验真＋许可门（web／software／qfclash 三渠道 `evaluate()`，封禁／G1–G5） | `server/ext/server.js:2162-2169`（login-check）；`server/loginshim/server.js:450`（web login-check）；`server/ext/license-core.js:640-744` | V3-G8 | V3-G6 | 登录鉴权与访问控制是 G8 的“访问控制”本体；门控码同时是商业权益状态，G6 交叉引用 |
| A-G4.1b | 密码二次验密（敏感操作前重新输入账号密码；封禁误报时二次验密） | `server/loginshim/server.js:440-455`（verify-password）；`server/ext/lea/lea-routes.js:10-14`（`verifyPassword` 依赖） | V3-G8 | — | 纯身份验证加强，无商业规则成分 |
| A-G4.1c | 会话管理：ext 会话 30 天、xid 30 天、好友／聊天会话 12 小时（记住设备 30 天）、单条 xid 靶向撤销＋账号级撤销、转赠／封禁联动强制下线 | `server/ext/server.js:289`（SESSION_TTL_MS）、`:400-431`（revoked-xid）、`:3087-3093`（单条撤销）；`server/friends/server.js:67`；`server/friends/chat/chat-server.js:644/682` | V3-G8 | — | 会话生命周期与撤销是访问控制核心 |
| A-G4.1d | LEA API Key 鉴权：Bearer＋Key 前缀＋状态检查（吊销／过期即 401 `QFR_API_KEY_REVOKED`）＋时间戳／nonce 防重放（±60 秒窗口） | `server/ext/lea/lea-core.js:2949-2990`（`authenticate`）；`server/ext/lea/lea-routes.js:330-341`（`bearerAuth`） | V3-G8 | — | API 身份验证与防重放，属安全访问控制 |
| A-G4.1e | MFA：注册／验证／全员强制 MFA 门（恢复票据签发须控制台会话＋密码二次确认＋MFA；未启用 MFA 时 fail-closed 503；24 小时冷静期；挂失不降级） | `server/ext/lea/lea-routes.js:66-85`；`server/ext/lea/mfa-core.js` | V3-G8 | V3-G6 | MFA 是身份验证；恢复票据关联“恢复被停控设备”这一商业权益恢复动作，G6 交叉引用 |
| A-G4.1f | 购买前必须登录（TC-001；未登录点购买进登录并保留已选套餐） | 验收规范 §三 WEB-KEY-001 契约；`server/ext/orders-core.js` 建单须登录态（`server/ext/server.js:2740` 后的 auth 链） | V3-G6 | V3-G8 | 该项证明的是购买流程的商业前置条件，主归属 G6；登录本身由 G8 覆盖 |

### A-G4.2 权限隔离（Authorization / Isolation）

| 子项 | 内容 | RC 证据位置 | 主归属 | 辅归属 | 归属理由 |
|---|---|---|---|---|---|
| A-G4.2a | 三渠道许可门隔离：web／software／qfclash 各自判许可（G1–G5、BAN_*、DEVICE_BANNED／DEVICE_REVIEW），qfclash 永不判槽位、不记绑定 | `server/ext/license-core.js:640-744`（`evaluate()`） | V3-G8 | V3-G6 | 资源级授权是 G8 访问控制；门控结果即商业权益状态，G6 交叉引用 |
| A-G4.2b | 网页版远控服务端权益复核（创建会话、取控制权、续期时查真实权益；不许只用前端按钮控权限） | 验收规范 §五.2、TC-002；RC 现状见 P1-05 T-02：**仅登录时判一次，会话／控制／续期无复核** | V3-G8 | V3-G6 | 服务端授权检查缺失是安全缺陷（越权控制属 P0）；同时是试用／付费商业规则的执行，G6 交叉引用 |
| A-G4.2c | 设备槽位隔离（G3：pc 满 2、mobile 满 1 才拒；设备码只存 SHA-256 哈希） | `server/ext/license-core.js:77-83`（SLOT_CAPS）、`:730-740`（G3 判定） | V3-G6 | V3-G8 | 槽位是商业规则（1 钥 2＋1）的执行，主归属 G6；越权绑定是隔离问题，G8 交叉引用 |
| A-G4.2d | 账号间数据隔离：节点清单按账号视角过滤（站长 siteadmin 全权除外）；好友闸口（非好友发消息 403，删好友即停发）；分享权限按授权范围、可撤销 | `server/ext/server.js:110-121`（mcFetchNodes 按账号过滤）；`server/friends/chat/friends-gate.js`（`areFriends`）；`server/ext/lea/lea-routes.js:24-29`（`listVisibleDeviceIds`） | V3-G8 | — | 跨账号越权访问是典型访问控制问题 |
| A-G4.2e | 权限撤销即时失效：封禁／转赠／换绑后撤销 xid、强制关闭 MeshCentral 会话、清 ext 会话 | `server/ext/server.js:605-610`、`:729-760`、`:3087-3093`；`server/ext/license-core.js:786-800`（`forceLogoutState`） | V3-G8 | V3-G6 | 撤销的即时性是访问控制；触发源是商业处置（封禁／转赠），G6 交叉引用 |
| A-G4.2f | 旧会话按服务端授权策略失效／受限（TC-020：权限到期但持有旧会话） | 验收规范 TC-020；RC 证据：xid 撤销＋`forceLogoutState`＋`evaluate()` 复核点（登录／me／device-report）；**续期复核调用点未发现**（见 gaps G-04） | V3-G8 | V3-G6 | 同 A-G4.2b：服务端授权持续性，G8 主、G6 辅 |

### A-G4.3 密钥保护（Key Protection）

| 子项 | 内容 | RC 证据位置 | 主归属 | 辅归属 | 归属理由 |
|---|---|---|---|---|---|
| A-G4.3a | 许可密钥原文保护：只存 `state.json`（0600），日志／镜像一律掩码（`maskKey` 只露首尾段），密钥串只存 SHA-256（`keyStrHashes`，退役串永不再生成） | `server/ext/license-core.js:1-22`（头注释）、`:60-64`（`maskKey`／`sha`） | V3-G8 | — | 敏感数据保护是 G8 的明示项 |
| A-G4.3b | LEA 密钥生命周期：签发／吊销／过期／换绑吊销、grant_epoch 世代（F-02）、设备 P-256 绑定＋签名验签、Ed25519 信封签名、LEA 服务端公钥验签 | `server/ext/lea/lea-core.js:871-877`（`verifyEnvelope`）、`:939-945`（`verifyTicket`）、`:1842-1879`（设备绑定验签）、`:1932/1969/2184`（状态检查）；`server/lock/dispatcher-pubkey.txt`（公钥文件，值不入交付物） | V3-G8 | — | 密钥全生命周期保护，纯安全项 |
| A-G4.3c | 聊天密钥托管边界（F-001）：sessionCopy 由服务端主密钥 AES-256-GCM 包裹（600 文件）、仅凭本人有效会话取回；诊断／日志禁键 31 项（含 sessioncopy／wrappedpriv／wrappedvault／password／token 等） | `server/friends/chat/chat-server.js:362-417`；`server/ext/lea/forbidden-keys.js`（31 键）；`server/ext/qf-diagnostics.js`（同表过滤） | V3-G8 | V3-G5 | 密钥托管与脱敏是 G8 敏感数据保护；对外文案口径（是否称 E2EE）同时计入 G5 内容真实性 |
| A-G4.3d | 购买密钥发放与幂等：服务端核价、grantsByOrder 同表同落盘、崩溃恢复归属戳、重复审核／重复回调不重复发放 | `server/ext/license-core.js:1066-1130`（`grantPurchase`）；`server/ext/orders-core.js:496`（一审发放） | V3-G6 | V3-G8 | 发放是商业规则执行（G6 主）；幂等缺失会导致重复发放这一 P0 安全／资金问题，G8 交叉引用 |

### A-G4.4 敏感操作（Sensitive Operations）

| 子项 | 内容 | RC 证据位置 | 主归属 | 辅归属 | 归属理由 |
|---|---|---|---|---|---|
| A-G4.4a | 支付人工二审与判假处置：付款截图审核、一审发钥／二审结案、判假 B7 永封＋密钥回收、重复提交拦截 | `server/ext/orders-core.js:425`（ALREADY_SUBMITTED）、`:468-535`（两阶段审核）、`:535`（B7 永封） | V3-G6 | V3-G8 | 支付审核是商业流程（G6 主）；判假封禁与资金安全是 G8 交叉引用 |
| A-G4.4b | 紧急停控（emergency-stop）与恢复票据：控制台会话＋密码二次确认＋全员强制 MFA；票据一次性、与本次请求绑定；恢复信封下发前票据记 consumed_pending_clear | `server/ext/lea/lea-routes.js:66-79`、`:432-439`；`server/ext/lea/lea-core.js:1016-1023`（`verifyRecoveryTicket`） | V3-G8 | — | 最高敏操作（停控／恢复控制），纯安全项 |
| A-G4.4c | 封禁／解封／申诉裁决链：申诉上限（永久 2 次、其余 3 次）、串行化裁决（`decideAppealLocked`）、解封恢复钥按套餐分流、改判审计 | `server/loginshim/server.js:879/914`；`server/ext/server.js:1478-1563`；`server/ext/license-core.js:368-410` | V3-G6 | V3-G8 | 封禁申诉是商业权益处置流程（G6 主）；封禁本身是访问控制，G8 交叉引用 |
| A-G4.4d | 隐私锁敏感操作守卫：`LOCK_REMEDIATION_PAUSE` 写死常量拦截 enable／update（含桥内第二道拦截）；服务端只提锁定意图、不自行宣布成功 | `server/friends/lock-state.js:21-33` | V3-G8 | V3-G3 | 锁操作是敏感安全操作；其三端状态一致性同时与 G3 三端一致性相关，G3 交叉引用 |
| A-G4.4e | dangerous 操作：`muse.execute.dangerous` 作用域、按 key／账号／IP 限流、幂等键＋请求指纹、UNKNOWN 态下 dangerous 拒绝、审计留痕 | `server/ext/lea/lea-routes.js:100`（DANGEROUS_SCOPE）、`:190-191`（限流）、`:354-425`（幂等与 UNKNOWN 拒绝） | V3-G8 | — | 高危命令执行控制，纯安全项 |

## 汇总计数（逐行复核）

- 子项总数 21 项：A-G4.1 组 6 项（1a–1f）、A-G4.2 组 6 项（2a–2f）、A-G4.3 组 4 项（3a–3d）、A-G4.4 组 5 项（4a–4e）。
- 主归属 V3-G8：16 项——1a、1b、1c、1d、1e（5）＋2a、2b、2d、2e、2f（5）＋3a、3b、3c（3）＋4b、4d、4e（3）。
- 主归属 V3-G6：5 项——1f、2c、3d、4a、4c。
- 交叉引用（辅）：V3-G6 辅 6 处（1a、1e、2a、2b、2e、2f）；V3-G8 辅 5 处（1f、2c、3d、4a、4c）；V3-G5 辅 1 处（3c）；V3-G3 辅 1 处（4d）。16＋5 ＝ 21，与子项总数一致。

## 待 QA 复核点

1. A-G4.2b／A-G4.2f 的主归属：本表定为 V3-G8（服务端授权缺失是安全缺陷）。若 QA 认为试用网页版首先是商业规则问题，可改主归属为 V3-G6、G8 为辅——须审批留痕，不由本线擅自改。
2. A-G4.3c 的 G5 交叉引用：F-001 文案口径（官网功能页 vs 软件内帮助层）是否同时计入 V3-G5 内容真实性，请 QA 确认。
3. 本表只拆分归属，不判定任何子项通过／不通过；A-G4.2b 在 RC 现状下是不一致项（见 P1-05 T-02），其门禁结论待行为修复＋复测后由审批定。
