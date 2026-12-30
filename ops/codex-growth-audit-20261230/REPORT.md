# 邀请、找回、设备上限一致性审计

Muse 委托的候选交付，基线为任务开始时的 origin/main，提交 886c7bd89224dfbdf2e7e8775350e16af2ccb439。候选分支为 candidate/codex-growth-audit-20261230。代码审计终点为 40e6ece48fe743a702c6d6acb76c38d0bf0c3cbb，其后仅追加本报告、复测脚本与证据。

**确认 22 项实际问题，其中 19 项已修复，另 3 项受缺失合同／冻结接口约束，列入缺口 G1、G6、G7。新增测试最终实测 143/143 通过，包含明确复现未解决缺口的观察测试；这不表示邀请发奖等缺失链路已通过产品验收。剩余 8 项设计或交付依赖缺口。** 分支共 21 个提交，构成为 1 个整理提交、19 个问题修复提交、1 个报告及证据提交。

没有合并 main，没有部署，没有运行生产改密、停服、发奖或注销任务，没有打开活动或注销生产开关。license-core.js 未改，基线与候选 SHA-256 均为 fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077。正式版号、下载清单未改。新增的积分文件核对只参与积分读写；普通许可连接、键鼠路径没有新增健康、新鲜度、过期门。涉及的界面改动使用黑白灰。

## 核实的现状与口径来源

- 当前 main 的树中确实没有 growth-ledger、growth-core、review-schedule-core。使用实际 ext HTTP 服务、仅在测试子进程设置活动已上线时，活动查询、邀请码视图、绑定、领取入口均实测 503/GROWTH_UNAVAILABLE。根因仍在，并非本地稀疏检出造成。
- 读过 candidate/codex-bot-verify-20261229 的报告，以及 candidate/codex-delete-audit-20261229 的报告。它们只作参考，没有作为施工基线，没有整体移入或挑入其提交。另查到较早未合入分支有 growth 实现，但它不属于当前 main 的定版合同，未将其中数值当成授权规则恢复。
- 当前 license-pages.js 的福利文案明确写有 2000 积分换 7 天 Pro、每月 1 次、每年 12 次，且不开通网页版远控。F01 依此恢复缺失的兑换限额函数，按上海日历、完整 Pro 发放流水核对。没有给邀请活动编造奖励阈值、比例或天数。
- 当前活动页面明确写“2030-01-01（北京时间，含当天）”。因此统一结束点为 2030-01-02T00:00:00+08:00，即 2030-01-01T16:00:00Z。未把“含当天”改成当天零时截止。
- 当前冻结许可核心已实现账号级电脑 2＋移动设备 2，Pro 的上限为 null。Pro 到期按既有规则保留已占名额，新设备受普通上限约束。本次不自动解绑存量设备。
- 改密会话口径采用 main 已有 account-selfservice-page.js 的“全部登录会话失效，须用新密码重新登录”，并覆盖好友、论坛、聊天独立会话。API 密钥没有现成的“改密即撤销”规则，保持原策略，实测原密钥记录未撤销、验证仍有效。没有删除聊天钥匙或权益。

## 逐场景实测结论

“修复”指父版本复现失败且候选通过；“缺口”表示已实测到阻塞或不满足，未声称完整链路通过。全部原始结果见 evidence/final.tap；下面给出断言位置和实际边界。

| 用户要求的场景 | 实测结论 | 证据与实际行为 |
|---|---|---|
| 1 邀请链接生成→注册→奖励到账 | **缺口 G1**，注册连接部分已修复 F15/F16 | 真实活动入口、me、bind、claim-permanent-pro 均在缺模块时返回 503。真实 HTTPS 注册把邀请码交给 ext、保存 pending 回执并明确返回“账号已创建、邀请待完成”；许可已登记，正常软件登录仍可进行。未生成假的邀请链接或奖励。见 scenarios、invitation-intent、registration-completion。 |
| 同一被邀请人重复注册 | **修复 F05/F15/F16；实际奖励去重仍属 G1** | 真实 HTTPS 重复请求只调用一次 MC 建号；同一成功回调不延长 registeredAt，不重复发试用钥。再次申请奖励的实际入口仍是 503，不能据此宣称发奖去重已通过。 |
| 自己邀请自己 | **连接适配器修复 F15；完整活动缺口 G1** | 提供受控的权威邀请码记录时，自邀不调用绑定端口。真实缺模块入口对自邀输入诚实 503；没有真实增长账本的成功自邀样本。 |
| 邀请人已注销／同名重注册 | **修复 F15 的错误放行；身份代际缺口 G2** | 权威查询返回不存在、不可用、没有稳定主体，或主体代际改变，均不触发绑定。没有用邮箱、IP、共享设备推断邀请人；生产组合不伪造 subject。 |
| 活动到期前后各一秒 | **修复 F17；开放期发奖仍属 G1** | 在真实子进程中控制 Date.now，截止前 1 秒缺账本时 503；截止整点及后 1 秒状态为 ended，入口关闭。纯政策测试另外给出健康账本时前 1 秒 open、未获上线开关时 not_launched，以及等价 UTC／上海时刻。没有改宿主机时钟。 |
| 2 邀请奖励并发发放 | **缺口 G1** | 6 个并发真实绑定请求全部 503，未发生扣分、发奖或串入另一账号钱包。没有可运行增长模块，无法实测“成功奖励并发结算”。 |
| 邀请奖励发一半落盘失败后重试 | **缺口 G1** | 连接适配器对绑定拒绝／异常返回明确 partial；真实注册保留邀请码与原始 registeredAt。奖励账本和幂等奖励接口缺失，不能构造一个假的发奖器当成产品通过。待补接口见 G1。 |
| 积分兑换 Pro 重复／并发 | **修复 F01/F02/F19** | 真实 HTTP 两请求只扣一次 2000，只有一条 points 来源 Pro grant，重复请求命中本月限兑；另一账号 37 分保持不变。完整发放历史保留月／年限额，不能用截断积分流水刷兑。见 http-admission、pro-quota。 |
| 积分扣款后权益已发、完成回执失败、重启再补 | **通过，补强异常验证 F02** | 使用真实许可核心和临时磁盘，最终积分回执写入故障时返回 pending；重启读取真实 Pro grant 后补回执，不重复扣款、不重复发权益，余额 3000。无 grant 时只退一次分。见 persistence、settlement。 |
| 损坏余额／重复扣款凭证／档位、归属、成本不匹配 | **修复 F02** | 不把损坏钱包修成可花余额，不凭不匹配 pending 自动退款或发奖；保持 pending，原对象和文件保留。 |
| 3 普通会员第 3 台电脑／第 3 台手机 | **修复 F07/F08 的协议与执行分歧** | 实际 login-check、device-report 都返回 G3、enforce=true；冻结 bind 合同保留 KEY_BOUND 拒绝。两类各自第 1、2 台继续允许，多把钥不能叠加名额。Windows JS、Android Dart、网页渲染实测显示 2＋2，显式 null 显示不限。 |
| 解绑后重新接入 | **现有审核换绑路径通过；冻结异常缺口 G7** | 按现有页面合同，通过 executeRebind 审核换绑替换同类最早设备，不改变名额；重复执行 alreadyBound，不重复占槽。被替换的旧设备再次接入、槽满时明确 G3，未被替换的另一设备正常。仓库没有独立的用户任意解绑接口，未另造解绑产品规则。 |
| Pro 不限设备 | **通过，显示错误已修复 F07** | 真实 HTTP Pro 连入 6 台移动设备；核心矩阵分别接入 5 台电脑和 5 台手机均允许。状态 pcMax/mobileMax 为 null，端上保留该协议。 |
| Pro 到期降普通 | **按既有规则通过** | 在仍有有效普通试用权益的夹具中，Pro 到期整点已绑 5＋5 设备继续允许，新设备 G3。没有把过量存量设备自动踢掉；也没有声称无任何有效普通权益时仍允许连接。 |
| 两台设备抢最后一个名额 | **单服务写者下通过** | Promise 并发与真实 HTTP 并发各验证一次，只一个新设备成功、另一个 G3；旧设备仍允许。两独立核心写者及两真实进程的旧快照覆盖另见 G6，不混作通过。 |
| 绑机重复、落盘失败、重启 | **正常占槽通过** | 同设备重复入场不重复占槽，普通占槽 save 失败回滚，原文件不变；重启后已占两槽仍拒绝第三台。审核换绑的失败回滚不同，实测不满足，单列 G7。 |
| 4 找回令牌过期／整点／重复使用 | **修复 F06/F12** | 最后 1 毫秒有效，恰到 expiresAt 及之后失效；已完成令牌删除、重复请求 400，不再次执行改密。异步哈希跨过到期点时也拒绝执行。TTL 未配置时审批拒绝且不写原文件，见 G5。 |
| 令牌跨账号、错用途、重复 token、管理员审批误签 | **修复 F06/F12** | 请求自填 bob 不改变已批准 alice 的目标；key/username 不匹配、同 token 对应两条记录、换绑／封禁申诉冒充密码重置均拒绝。没有把自填邮箱当成身份凭证。 |
| 找回中途 SIGKILL、重启 | **修复 F12/F13，未知负结果缺口 G4** | 在 executing、applied 两个落盘检查点真实 fork 并 SIGKILL；重启后不再盲目改第二次密码。applied 只重试清理；executing 无权威凭据回执保持待核对。有实际原子 DB 凭据回执时，可确认已执行并继续清理。SIGKILL 测试子进程显式保活，排除自然退出冒充终止。 |
| 找回后旧会话 | **修复 F09/F10/F12/F18** | 真实 ext、loginshim、好友、聊天、论坛服务联调，目标 ext 会话、社交会话、聊天令牌、论坛会话撤销，另一账号保留；组件测试另验证原生撤销调用与回执检查、SSO、xid 缓存；没有跑原生客户端，见 G8。MC 拒绝锁定／恢复、社交服务连接失败、文件写失败均不能完成找回；恢复后只补清理、root 应用仍一次。中性清理不设置 accountBad/banned。 |
| 找回后旧 API 密钥 | **按已有策略保留，通过** | 真实 API key desk 发出的旧密钥在找回后仍可验证，持久记录逐字未改；其他账号密钥／数据不受影响。此处没有新增撤钥产品语义。 |
| root 改密数据库损坏、原子提交和重复命令 | **修复 F13；外层包装脚本仍属 G4** | 实际 apply-pass 源码在隔离文件映射中运行，原始坏行、坏 spool、不匹配 revision 都拒绝写库；标准 NeDB 索引和无尾换行受支持。相同 operationId 只确认一次写入，新凭据变化使旧 receipt 失效；发布失败原库完整保留。未执行生产 sudo／systemctl／root 包装器。 |
| 5 注册台账与账号状态不一致 | **修复 F03/F04/F14/F15；自动补齐缺口 G3** | null／异常许可确认不能建号；已有 MC 建号但许可或回执失败明确 pending。旧许可账号缺试用／资源归属冲突均拒绝猜修；管理员入口不再按账号创建时间、未来时间戳“补造成功”。已知建号结果可以由可信注册回调幂等补登记，未知建号不靠 IP／设备认领。 |
| 注册重复、并发、中途进程退出 | **修复 F05/F11；未知结果缺口 G3** | 两真实注册进程争相同 IP 资源只有一份 claim；MC 等待期间实际 handler 只有一个 create；claim 的 SIGKILL、重启保留待核对。管理员真实并发创建同名账号不重复试用钥。没有按时间过期偷取未知 claim。 |
| 数据文件损坏、有效 JSON 的坏结构、落盘失败 | **修复 F02/F04/F11/F13/F19** | 真实 HTTPS 注册遇损坏 state 返回 503、MC create 次数 0；缺失的已知 state、坏 JSONL 历史、过期快照拒绝改写。积分文件在启动后损坏或被外部改动，查询／兑换 503，原字节保留、不发权益；该故障下普通许可连接仍允许。损坏许可文件启动失败且不覆盖。 |
| 子系统暂时不可用 | **诚实报错通过，自动恢复边界见 G1/G3/G4** | 非 2xx 即使带 ok:true 也不能成为许可成功凭证；注册门失败不建号。MC 建号未知结果保留 claim，社交清理失败保留已改密阶段，恢复后可只补清理。没有把未知建号或缺失奖励账本称作可自动补齐。 |

上述测试使用临时目录、回环动态端口、自签测试证书、测试账号。时间只注入测试进程。注册与各业务服务运行真实源代码及真实路由；MC 控制通道使用受控 WebSocket 传输，root 停服与调用包装器由隔离适配器代替。apply-pass 本身的文件解析、锁、备份、原子替换和回执读取真实执行。未运行真实 MeshCentral 守护进程或任何生产数据命令。Chat 的加密算法与消息协议没有改动。旧会话结论覆盖已知持久会话与缓存撤销；真实 MC 包装器停启期间、在途 SSO／身份核验跨越改密提交点的签发仲裁未做真实守护进程验证，列入 G4，未当作通过。

## 每个修复的复现与提交

共同整理前置为 733754192b072b18a15dcfa55fd3553b515c77d5，只把原有注册完成过程拆成可分别审阅的阶段，保留基线业务行为。先挑该提交，再按需挑下面的单个修复。每个问题的测试和修复在同一独立提交内；验证脚本把该测试移植到实际父版本获得红灯，再在“整理前置＋该一个提交”上获得绿灯。

| 问题、父版本复现与修复 | 修复提交 | 复现测试 | 父红 | 单挑绿 |
|---|---|---|---:|---:|
| F01 Pro 兑换调用不存在的限额函数；复现月／年边界及截断积分流水。恢复按权威 Pro grant 计数的限兑。 | 62a4bd7f149e62cb054fb30a1c407f280eba279c | [test-growth-pro-quota.cjs](../../server/ext/test-growth-pro-quota.cjs) | 4 | 4 |
| F02 损坏钱包／错归属 pending 可能被结算；复现缺扣款、重复扣款、错成本／档位／归属。拒绝猜补、保留待核对。 | e223cb0d9bcba8e1244db7e3bf39362b1847a544 | [test-growth-settlement.cjs](../../server/ext/test-growth-settlement.cjs) | 4 | 8 |
| F03 register-check 不可用、回执不严格时仍建号；复现 null、畸形响应和未确认来源。确认门失败即不建号。 | 1ebd4518f1f07dc3f5c517bf584e53b9e829ef93 | [test-growth-register-gate.cjs](../../server/ext/test-growth-register-gate.cjs) | 5 | 6 |
| F04 MC 已创建但许可／本地回执失败仍报成功；分别注入两条开户路径落盘故障。明确 accountCreated 与 pending。 | 4749994d63555c1211646e2f1a03daf9f39cf711 | [test-growth-register-receipt.cjs](../../server/ext/test-growth-register-receipt.cjs) | 8 | 10 |
| F05 并发注册可重复创建且未知结果可被重试；真实双进程资源 claim、handler 并发及 SIGKILL 复现。持久独占、未知结果不偷取。 | e7329d9de10b06384089f64aba526f7b04f4d26b | [test-growth-register-reservation.cjs](../../server/ext/test-growth-register-reservation.cjs) | 5 | 5 |
| F06 令牌缺到期、归属或用途约束；复现过期、重复映射和审批错用途。有限期由批准配置决定，未配置拒绝签发。 | 43bf8c9dd0c72cd9a351c9a6e1f2d2c4d832b13c | [test-growth-reset-token.cjs](../../server/ext/test-growth-reset-token.cjs) | 6 | 6 |
| F07 Windows／Android 仍显示 2＋1，null 被当普通上限；执行实际 JS、Dart 和网页脚本复现。统一 2＋2 与不限哨兵。 | a6678e21545e75d3f543a86c5ad7f78a77fc34cf | [test-growth-quota-display.cjs](../../server/ext/test-growth-quota-display.cjs) | 4 | 4 |
| F08 非名单用户的 G3 在影子模式可被放行；复现接入与绑定分歧。仅实际 G3 额度拒绝强制执行。 | 96f883bfadeba89b1ca0821475d421125456cb4a | [test-growth-quota-enforcement.cjs](../../server/ext/test-growth-quota-enforcement.cjs) | 1 | 2 |
| F09 旧会话清理不能确认落盘，漏原生／社交并可假成功；复现写失败、社交故障和错误回执。增加中性跨服务清理及完整确认。 | b84a146be9f474ba665f5976af0fda151815dd3d | [test-growth-recovery-sessions.cjs](../../server/ext/test-growth-recovery-sessions.cjs), [test-growth-social-recovery.cjs](../../server/ext/test-growth-social-recovery.cjs) | 13 | 14 |
| F10 内部 RPC 可把非 2xx 的 ok:true 当成功；实际 HTTP 与响应事件注入复现。三个许可客户端及 ext 均拒绝错误 HTTP 状态。 | 4ec25a78a88f13b9a689a3784b96a925589ca25e | [test-growth-internal-receipts.cjs](../../server/ext/test-growth-internal-receipts.cjs) | 4 | 4 |
| F11 注册损坏文件被当新空账本并覆盖；复现坏 JSON／JSONL、缺失既有 state 和旧快照。严格读、CAS 与持久写确认。 | 9a2f67db5dab2c01b1ad36e48e72d34989e70c2b | [test-growth-register-state.cjs](../../server/ext/test-growth-register-state.cjs) | 5 | 5 |
| F12 找回并发、进程中断可重复改密并提前消耗／确认；复现双请求、哈希跨期、检查点 SIGKILL。持久阶段机，只恢复可确认步骤。 | 356eccbc0cd6a4ca90f5d86f15bd5f8d4e37d1c9 | [test-growth-reset-flow.cjs](../../server/ext/test-growth-reset-flow.cjs) | 12 | 13 |
| F13 root writer 跳过坏 NeDB 行、追加非原子且无幂等凭据回执；隔离实际写库源码复现。版本 CAS、原子替换、操作回执。 | 3696e22e2eff8822041e3d00b168cdab60d437ca | [test-growth-credential-writer.cjs](../../server/ext/test-growth-credential-writer.cjs) | 6 | 7 |
| F14 管理员入口按账号年龄／未来创建时间补造开户成功；注入未知 MC 回执与缺许可账户复现。只接受匹配账号的真实完成回执。 | 76988dc6d2b339017b5bb0381063f40686fa6a90 | [test-growth-admin-create.cjs](../../server/ext/test-growth-admin-create.cjs) | 4 | 5 |
| F15 注册回调覆盖资源归属、重写注册时刻并吞邀请失败；复现他人资源、重复回调、旧代际邀请人。幂等登记、诚实部分结果。 | 7155d7947c0f4001737d817f6180ef56a6bda126 | [test-growth-registration-completion.cjs](../../server/ext/test-growth-registration-completion.cjs) | 8 | 8 |
| F16 自助注册丢弃邀请码与待完成结果；执行真实 handler 复现。转发、持久保留意图与结果，不以邀请故障拦普通许可登录。 | 03472a6c715bac85bb4fe63d0a29b13590ff44df | [test-growth-invitation-intent.cjs](../../server/ext/test-growth-invitation-intent.cjs) | 4 | 5 |
| F17 截止后缺账本／旧账本仍不能可靠关闭入口；复现截止整点及前后 1 秒。固定上海截止，禁止缺服务宣布开放。 | 47d352fc7ac6eb9175dc3dd2ad6fcfdbcd1c7c2c | [test-growth-campaign-boundary.cjs](../../server/ext/test-growth-campaign-boundary.cjs) | 4 | 4 |
| F18 MC edituser 只匹配 responseid，不检查 result；复现 denied／缺 result。只接受成功锁定与恢复回执。 | 1311baf69b303a9e6d197c30cdc3e5de663e03a8 | [test-growth-session-ack.cjs](../../server/ext/test-growth-session-ack.cjs) | 2 | 3 |
| F19 积分启动后文件损坏／外部变更会被旧缓存覆盖；真实文件、双实例及失败发布复现。读写前核对、锁与原文件保护。 | 40e6ece48fe743a702c6d6acb76c38d0bf0c3cbb | [test-growth-points-storage.cjs](../../server/ext/test-growth-points-storage.cjs) | 4 | 7 |

表中“父红”是实际失败的测试数，“单挑绿”为该问题全部测试数。完整逐项统计、SHA、测试文件及退出码见 [evidence/checks.json](evidence/checks.json)。不存在 cancelled、skipped 或把未执行记为通过的情况。TDD 的部分场景使用受控故障端口；原有 handler、核心和磁盘写入仍真实执行，并非把期望结果写进假的业务模块。

已实际验证 19/19 单独挑入成功；在完整修复终点上分别回滚 19 个提交均无文本冲突，各自剩余单测通过。回滚某修复会恢复该缺陷的旧行为，它所属的复现测试也随该提交回滚移除，不能把“剩余单测通过”理解为缺陷消失。逐次回滚的剩余测试数在 checks.json 中逐条列出。

## 剩余缺口、建议接口与决策归属

| 编号 | 已证实缺什么、当前边界 | 建议接口／需要补齐的材料 | 谁定夺 |
|---|---|---|---|
| G1 | **实际问题**：增长模块和完整定版活动合同未在 main，实际 503。无法验真成功链接→注册→有效邀请→奖励落账，也无法测试实际奖励发到一半的恢复。 | 提交经批准的 growth 模块、代码入口格式、普通／创始者定版规则与审核合同。奖励接口建议 accept(inviteeSubject, code, registeredAt, operationId)、settle(operationId)、status(operationId)，持久原始意图与唯一发放回执；数值从定版合同提供。 | 站长确认产品合同，增长后端负责人提交可运行正本。 |
| G2 | 邀请码只记用户名不足以区分“原邀请人已删、同名新号”。目前没有已定的不可变注册主体签发方。 | 账号服务提供 getRegistrationSubject(canonicalUsername) → exists、subject；邀请码发行时绑定同一 subject。签发、注销代际变化和审核主体由真实账号服务负责，不能由请求字段、邮箱、设备或 IP 自证。当前生产组合 subject=null，保持明确待确认。 | 站长＋账号与增长服务负责人。 |
| G3 | MC 创建命令没有注册 operationId 的可查询提交回执。网络超时或进程停在远端建号之后，不能安全区分未创建与已创建，也不能自动归还该 claim。 | createAccount(operationId, canonicalUsername) 与 creationStatus(operationId)；回执绑定同一远端创建操作，返回 not_applied／committed／unknown。许可、注册回执、邀请意图分别按该操作补齐；提供经身份确认的人工对账工具。当前未知结果默认保留 claim，不重复创建或按账号年龄认领。 | MC 集成／注册后端负责人，站长确定人工对账流程。 |
| G4 | 实际部署的 qfremote-appeal-setpass 包装脚本不在仓库，不能验真其停服、互斥、stdout 转发与进程终止收尾。候选只在确认 DB operation receipt 时恢复；没有回执的未知命令不能安全重放。 | 包装器提交可审阅正本，约定 operationId、expectedRevision、事务回执与确定的 NOT_APPLIED 证明，并明确停启切点与在途身份核验、会话签发的仲裁契约。当前确认成功需透传新版 apply-pass 的精确 operation 回执；异常／旧包装器不冒充完成。 | 运维/root 包装器维护者＋站长，部署另行批准。 |
| G5 | 找回令牌的有效期数值和旧无限期链接迁移没有定版。 | 站长批准 QF_RESET_TOKEN_TTL_MS；审批方持久 tokenPurpose、issuedAt、expiresAt、规范账号，旧凭证由站长重新核验后换发。本任务测试用 60000ms 只是夹具，不是产品默认；未配置即拒绝签发。 | 站长。 |
| G6 | **实际问题**：两个独立冻结核心实例、两个真实进程都能从旧快照放行，后写覆盖前一设备槽。现有架构声明 ext 是唯一写者，核心没有跨进程事务或 fencing revision。 | 冻结接口需提供单写者租约或 read-modify-commit(expectedRevision)，并保证全部写入者遵守。只给本次某个调用套文件锁无法证明其他写入者也受约束；未修改冻结文件或生产编排。当前保证仅限既有单写者服务内并发。 | 站长与 license 冻结正本维护者。 |
| G7 | **实际问题**：冻结 executeRebind 在 save 前修改内存，并先追加审计／邮件；故障测试证明落盘失败后内存与磁盘不同。成功重试幂等不能替代失败原子性。 | executeRebind(operationId, expectedRevision) 原子提交槽位、审计意图、通知 outbox；失败恢复内存，已提交事件按同一操作去重。不通过猜测截断共享日志“回滚”，不触碰冻结字节。 | 站长与 license 冻结正本维护者。 |
| G8 | 仓库当前可测试的客户端实现是 Windows JS 与 Android Dart，未包含可构建的 Apple 原生实现和其发布源对应关系；因此不能宣称四个真实终端全量联调通过。 | 端负责人提供四端当前发布源／构建映射与额度协议测试入口，使用同一服务端 2＋2／null 协议联调设备新增、换绑与降级。 | 四端负责人＋设备产品负责人，站长定产品规则。 |

G1、G6、G7 是已复现实质问题，故实际问题总数 22，修复提交数 19；其余缺口是完成产品验收所需的接口、合同或源码依据。活动未开放、TTL 未批准、未知凭据结果不作自动成功处理。

## 测试统计与基线既有失败

- 最终 [evidence/final.tap](evidence/final.tap) 为 **143 tests、143 pass、0 fail、0 cancelled、0 skipped**。其中修复单测 120 项，ops 实测场景 23 项。Android 的 5 条底层断言已包含在其中一个 Node 测试内，不重复加总；重复运行、每次单挑、每次回滚也不累加为新测试。
- 3 条观察测试有意证明冻结边界缺口，包括单进程两实例、真实两进程旧快照覆盖以及换绑发布失败。它们的测试通过意味着复现可靠，产品相应行仍标“缺口”。邀请模块缺失的 503 同样只是诚实报错测试通过。
- 基线已有的 9 个回归脚本在 baseline 与候选中均为 **7 通过、2 失败**。失败为 server/ext/test-guardcheck.js、server/ext/test-presence.js，均因未提供现今许可核心要求的显式许可状态，抛 LICENSE_STATE_UNAVAILABLE。没有把它们算成本次引入或本次修复。
- 用临时目录显式初始化合法许可账本后，上述两脚本在基线与候选各自为 **23 passed、0 failed**，单列证据，不混入 143。Windows 原有许可脚本基线与候选均输出 pass:true。
- Dart 3.14.5 实际执行纯解析器，并完成 license.dart 与 growth_quota_test.dart 的 analyze，结果 No issues found。修改涉及的 48 个 JS/CJS 文件通过 node --check。git diff --check 通过。
- 未跑 Flutter 整体构建、APK／Windows 安装包、macOS／iOS 真机、真实 MeshCentral 的 chat/test-e2e.js、生产包装器、真实生产活动或任何部署验收。没有将这些项目写成通过。

原始基线与补充回归输出、冻结哈希和静态检查列表均在 evidence/。TAP 保留运行器原始缩进，目录 .gitattributes 仅对这些运行输出关闭空白风格检查；源码、报告及脚本仍做 diff 检查。统计只取最终成功运行，调试输出不计数。故障注入后修复重跑是为了验证恢复，不代表真实生产事故处理。

## 复测与挑入

当前 Cloud 复测环境使用 Node v24.22.3、Linux flock/fsync、Dart 3.14.5。第三方依赖放在仓库外，未提交 node_modules。此工作区可执行：

~~~bash
NODE_PATH=/workspace/audit/deps/node_modules \
GROWTH_DART=/workspace/growth-audit/tools/dart-sdk/bin/dart \
ops/codex-growth-audit-20261230/run-audit.sh

GROWTH_DART=/workspace/growth-audit/tools/dart-sdk/bin/dart \
python3 ops/codex-growth-audit-20261230/verify-commits.py \
  --deps /workspace/audit/deps/node_modules \
  --output /workspace/growth-audit/recheck
~~~

在其他工作区准备已有的 ws、libsodium-wrappers-sumo 依赖和 Dart，将路径换成该工作区实际路径即可。verify-commits.py 自建临时 detached worktree，依次实测父红、前置＋单提交绿、完整终点单独回滚后其余测试绿，最后删除自己创建的 worktree。不会 fetch、push、部署或操作用户工作树。

挑入以共同整理前置为起点，按表中完整 SHA 选择修复；可按顺序整批挑入，也可逐件审阅。恢复找回完整流程时须包含它调用的新回执、会话清理模块及对应好友／论坛／聊天文件，候选已一并纳入所属修复提交。代码支持仓库相对路径与既有 /opt 服务安装布局；若安装漏模块，操作明确失败或保持 pending，不降级为假成功。安装、批准 TTL、上线活动均不在本次候选交付中执行。
