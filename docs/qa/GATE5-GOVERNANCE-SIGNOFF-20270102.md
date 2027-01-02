# 第五门治理签认材料（2027-01-02）

状态：正式验收 2/8（第一、第七门已过），第五门 HOLD，未发版，线上 2.4.4。
本材料只供噜噜与站长直接裁决，不自签、不武装注销、不部署生产、
不合 main、不改冻结件/版号/下载清单。Apple 排除（3.0.1）。

## 已收口证据（不重跑）

- 注销原始计数已入固定树 `candidate/gates-evidence-pack-20270101`
  头 `a7702a9c`：核心 21 文件 123/123，加 freeze/theme 共 23 文件
  127/127，旧三败结论已撤销。噜噜已复审，原始整理收口。
- 15 天规则已隔离真跑：点了确定后 15 天没登录自动注销；15 天内
  本人正常主动登录自动取消；失败登录、静默续期、后台探测、
  管理员代操作不计。
- armed 默认关实测：`approvedSha256=null`，空批准回
  `DELETE_DISABLED`，设执行开关整单拒绝 `DELETE_NOT_APPROVED`。
- 生产生命周期验证 0/12（旧口径），新口径 GOVERNANCE_18 逐项
  表态、逐项留证，缺一项 armed 即 blocker。11 个
  step-unavailable 不因表态消失。
- GOVERNANCE_18 表态材料 18 行齐（16 purge + 2
  retain-anonymized），approver/decision/decidedAt/waiverReason
  空栏待签，无一推荐 waived。

## G1–G9 逐项待裁表

每项给出推荐裁法，站长/噜噜点头即可按推荐执行；不点头的项
维持 HOLD，不预武装。

| 项 | 现状 | 推荐裁法（待批） | 谁批 | 批了发生什么 | 不批卡在哪 |
|---|---|---|---|---|---|
| G1 登录确认签发 | HMAC 断言设计与拒绝路径已备（aud=login-cancel、exp≤120s、jti 单次、interactive/actor=self），消费者侧拒伪造/过期/重放已实测，缺签发端真实现 | 签发边界定 loginshim；生产内网密钥由站长侧生成落位，不进仓、不进聊天 | 站长定边界与密钥落位，噜噜复审 | 父线做签发端候选+验签接线+合成账号全链隔离测试；G-D2 可执行 | G-D2 无法签发，clear-registration 步不可用 |
| G2 MC 非封禁删除＋持久围栏 | 社交 purge 已补大半，MC 本体 removeAccount/fenceAccount 无实现；3.0 口径 MC 全面移除，运行时仍连 8443 未切流 | 不在 MC 内建删除；账号主体权威归 QFRemote 账号登记（ext/LEA），MC 只作设备节点；fence/delete-account 在 ext 侧做持久围栏与账号关闭 | 站长/噜噜定路径与 subject 权威 | G4、delete-account、fence-account 可落码；MC 切流后旧问题随本体消失 | delete-account、fence-account 两步不可用，连带 G4 |
| G3 许可关闭事务 | 无实现；license-core 冻结字节未动，条件签认行为 0/22，普通 reclaim 保留 Pro/历史已实测 | 批准独立变更包先备规格与夹具（不动冻结字节，部署另批）；未用积分随注销清零，未决兑换单取消并留匿名订单痕 | 站长批冻结模块独立变更与积分口径 | closeLicenseAccount 可施工隔离验证；unbind/void 两步有落点 | unbind-devices、void-entitlements 两步不可用 |
| G4 注册台账签发 | 可信校验入口与接线步已备，缺生产签发方 verifyClosedRegistrationRows | G2 subject 定版后由 ext 侧签发，精确 bucket/key/at 行集+代次核对 | 随 G2 一并定账号权威 | clear-registration 可用，同名重注册代次隔离可证 | clear-registration 只有骨架 |
| G5 冻结残留清理 | clear-freeze 存在但保留 freeze 行，无按 subject+operationId 清理接口；骨架 6/6 | 按 subject+operationId 清冻结/封禁残留，保留共享设备/IP 上他人记录，审计只留标识哈希墓碑 | 站长/噜噜定归属与共享记录留存口径 | clear-freeze-bans 可用 | clear-freeze-bans 步不可用（端口注入时可降 blocker，口径仍未定） |
| G6 主题模块 | 资产最齐：theme-core/palettes/theme-ai-core 已回收对齐，purge 骨架 3/3，开关默认关 | 候选进合入树重跑全量，补 purge 接口清主题/图标/生成任务/结果文件并停异步写回，修 `_image` 明文残留；生产开关随 armed 门开 | 无需站长拍板，噜噜复审进树结果 | delete-theme 步可用（开关开时） | 不批进树则 delete-theme 默认不可用 |
| G7 官网反馈归属 | 本站落盘可删，已中继邮箱副本删不掉只留 owner 哈希墓碑；历史 feedback.jsonl 只有自填 contact，归属不可证明 | 历史邮箱副本：我方系统内可识别副本删除，已投递邮箱副本 retain-anonymized 不再使用并如实披露；新数据写入已核验身份代次 | 站长裁历史副本留存口径 | delete-feedback/unattributed 口径定版，生产验证可留证 | delete-unattributed-feedback 步口径未定 |
| G8 历史去关联 | retain-audit 设计在案（留痕+标识哈希），去关联骨架 19/19，无生产实现 | 订单/审计保留金额、时间与标识哈希供对账，账号标识解绑去关联；许可/订单/审计/申诉/注销日志同口径 | 站长定数据范围与对账边界 | detach-retained 可用，retain 两项可生产验证 | detach-retained 步不可用 |
| G9 OS 重启可信时间 | 东京 chrony 实测同步偏差微秒级，探针适配器入树默认关 fail-closed；剩重启后墙钟错误时证明 deadline 已到 | 可信时间=chronyc 探针+周期落盘签名时间戳心跳双证（不用 timedatectl）；生产启用探针随 armed 门批准 | 站长/运维定来源口径，启用随 armed 批 | 时钟失信双停有据，15 天到期判定可信 | 探针不启用则 armed 前置 clock-untrusted 恒拦 |
| 新增 device-fingerprint | 五处账号关联落点盘清，候选真删测试 9/9，未接线、五端口未注入，AUTHORITY_GAPS 剩此一项拦截 | A 真删：删本人指纹关联，共享/改绑保留他人；清单独立列第 19 项，不并入 unbind-devices | 站长/噜噜裁 A/B/C 与清单形态 | 权威缺口清零，治理表扩 19 项逐项表态 | authority-gap-open 恒拦 armed |
| 流程 批准人落盘 | approver/decision 空栏，批准记录落盘位置未定 | 站长批 armed 批次，噜噜复审，父线执行并把批准记录（绑 dryListHash、≤24h、maxBatch=1、首批只含专用测试账号）落仓内固定树留痕 | 站长批，噜噜审 | G-D4 可签批准，armed 首批可跑专用测试账号 | 无批准人落盘则 armed 整单拒绝 |

## 521 七类逐类签认表

七类材料齐、演练三阶段对平、追踪号无重复、原账未改，只差签。
未签不生效，禁止报落实 34/未验收 380。签后唯一报七类。

| 类 | 数 | 签认含义 |
|---|---:|---|
| 落实 | 24 | 已落实，不随签认变化 |
| 治理登记 | 83 | 治理类单列，不计产品验收分子 |
| 已实现未验收 | 257 | 隔离验已过，同版包逐号验收前不算落实 |
| 补定位未验收 | 50 | 定位不等于实现，单列不并入已实现 |
| 未做 | 31 | 真未做，不随签认变化 |
| 证据不足 | 40 | 不随签认变化 |
| 废止 | 36 | 含固定尾句废止令转入 |
| 合计 | 521 | 分母不去重，同题只标注重复关系 |

九句批准原文在案（`SEVEN-521-DELETE-CHECK-20261231.md`）：
1–4 父线签认即可，5 父线明确表态，6–9 父线/站长定版，
第 3 项须与 7A 同批签。注意九句原文写「正式验收仍 0/8」，
现正式已 2/8，签认时请签认人明示句面正式计数按现行 2/8
理解，或改句后签，材料不擅改原文。签后动作：记录签认
（日期/签认人/签哪几项，批准句原文存档）→ apply 新副本 →
更新证据板。C-08、C-13、W-125 不随签认变化。

## 生产验证 0/12 逐项：隔离能补 vs 必须生产批准

旧 12 项已扩 GOVERNANCE_18。隔离合成证据已齐大半，
生产验证一项未跑。逐项如下（验证法均为专用测试账号）：

| 旧# | 项 | 隔离证据 | 生产验证法 | 归属 |
|---|---|---|---|---|
| 1 | revoke-sessions | sessions 7/7 | 双端在线→到期→双踢+重连拒绝+回读零会话 | 必须生产批准（G-D4/D5） |
| 2 | unbind-devices | 明确拒绝不冒充 | 绑 2 台→到期→设备列表空、旧设备连不上 | 先批 G3，隔离补实现，生产验证另批 |
| 3 | void-entitlements | 拒绝路径 4/4 | Pro+积分账号→到期→权益积分查询零 | 同上 |
| 4 | delete-profile+delete-theme | profile 4/4、theme 3/3 | 昵称头像主题→到期→档案/主题查无此人 | 隔离已齐，生产验证另批，theme 开关随 armed |
| 5 | delete-social | social 6/6+purge 10/10 | 互加好友发帖→到期→对方列表无此人、帖删、他人回复保留 | 隔离已齐，生产须开社交武装+双钥另批 |
| 6 | revoke-api-keys | api 4/4 | 生成钥→到期→旧钥 401/403、说明书失效 | 隔离已齐，生产验证另批 |
| 7 | delete-feedback+unattributed | feedback 4/4 | 提交反馈→到期→列表空编号查不到 | 先裁 G7 口径，生产验证另批 |
| 8 | revoke-automation | purge-wiring 37/37 | 持票→到期→重连与自动化调用均拒 | 自动化授权落点隔离补，生产验证另批 |
| 9 | delete-owned-files | files 6/6 | 上传→到期→索引与实体均查不到 | 隔离已齐，生产验证另批 |
| 10 | delete-account+fence-account | ban 2/2 拒绝冒充 | 到期→账号不存在、旧密拒、同名重注册新代次 | 先定 G2 路径隔离落码，生产验证另批 |
| 11 | retain-orders+detach-retained | history-unlink 19/19 骨架 | 有订单→到期→订单在、标识解绑 | 先定 G8 口径，生产验证另批 |
| 12 | retain-audit+detach-retained | journal 11/11 | 到期→审计可查注销事件、标识哈希 | 同上 |
| 新增 | clear-registration | ledger-issuer 8/8 骨架 | 到期→台账无此代次、重注册隔离 | 先定 G1/G2/G4，生产验证另批 |
| 新增 | clear-freeze-bans | freeze-purge 6/6 骨架 | 带冻结残留→到期→残留清、他人不受影响 | 先定 G5 口径，生产验证另批 |
| 缺口 | device-fingerprint | 候选 9/9 未接线 | 指纹处置裁定后验证本人删、共享保留 | 先裁 A 真删+第 19 项，隔离接线，生产验证另批 |

生产验证执行单已备未执行：G-D1 off 部署+NTP chronyc 探针 →
G-D2 authVerified 签发（G1 定版后）→ G-D3 dry 列单核
listHash → G-D4 签批准（绑 dryListHash、≤24h、maxBatch=1、
18/19 项逐项表态）+ armed 一批只含专用测试账号 → 立即撤回
off 复核结算 → G-D5 逐项留证。15 日到期用时间注入证据，
不真等冒充。任一步失败整单 pending 不假报 executed，
时钟失信双停。

## 请裁顺序

1. 先裁 G2 路径+subject 权威（连带 G4、delete-account、fence），
   G1 签发边界，G3 冻结独立变更，G5/G7/G8 口径，
   device-fingerprint A 真删+第 19 项，批准人落盘。
2. 521 九句全 A 签认（句面正式计数按现行 2/8 明示）。
3. 裁定齐后父线隔离补齐各步实现与接线，11 个
   step-unavailable 逐个消，噜噜复审。
4. 最后才谈 G-D1 off 部署、dry、批准、armed 专用测试账号
   一批与 G-D5 生产验证。armed 批准单独批，不与裁定打包。

底线：裁定与签认本身不武装注销、不部署生产、不改冻结件；
生产注销开关保持关闭，armed 整单拒绝维持到批准齐备。
