# 第五门 step-unavailable 隔离接线（2027-01-02）

前提：站长 2027-01-02 15:03 确认治理口径按材料推荐（G1–G9 +
device-fingerprint A 真删第 19 项 + 批准人落盘口径）。
本分支 `candidate/gate5-steps-wiring-20270102`（基线 70ce5b4d）只做
隔离接线：不合 main、不部署生产、不改冻结件/版号/下载清单、
Apple 排除、armed 保持关闭（批准 pin 仍 null，
`QFEXT_ACCOUNT_DELETE_EXECUTE=1` 仍回 DELETE_NOT_APPROVED）。
正式验收仍 2/8，第五门仍 HOLD；生产验证另案。

## 11 个 step-unavailable 逐项处置

「消」分三档：真消（生产组装下端口齐、available=true）；
开关/配置消（代码齐，开关或站长侧密钥/路径配置齐才 available，
默认关是口径要求不是缺口）；未消（生产组装保持 unavailable，
隔离夹具已接线证明语义，差项逐项写清）。

| 步 | 处置 | 还差什么（生产） |
|---|---|---|
| revoke-automation | **真消**。LEA revokeGrant+revokeAllKeys（连带取消 job/在途）+按账号作废重连票据+回读零授权零活钥；端口不全仍 unavailable | 无代码差项；生产验证（持票到期被拒）另案 |
| delete-theme | **开关消**（G6 开关随 armed）。QFEXT_THEME_DELETE=1+dataDir 即 available，默认关 | armed 批次时开开关；生产验证另案 |
| delete-social | **开关消**（既有）。QFEXT_SOCIAL_DELETE=1+双钥齐即 available，默认关 | 双钥站长侧落位+armed 时开；生产验证另案 |
| clear-registration | **配置消**（G4 ext 签发）。buildLedgerWiring 组 issuer+verifier 注入 lic 构造 opts，精确行集+代次，步端口回读零残留；真实 license 消费者全链隔离实测 | QFEXT_EXT_AUTHORITY=1 + 台账密钥文件（QFEXT_LEDGER_CLOSE_KEY_FILE）站长侧落位；存量账号 subject backfill（见 fence） |
| fence-account | **配置消（半）**。ext 权威持久围栏端口已接（QFEXT_EXT_AUTHORITY=1 注入），subject 不符/未知 fail-closed | ①存量账号 subject backfill 迁移口径；②登录（loginshim/MC）、发钥、数据写入路径查 isFenced 未接——围栏记录有了、路径不查则围不住，生产启用前必须补 |
| delete-account | **配置消（半）**。ext 权威删除（先围栏、哈希墓碑、同名新代次）端口已接，未注入仍 BAN_REFUSED | 同 fence 两项 + MC 本体账号行随 MC 切流消失/登录路径改认 ext 权威；在此之前删 ext 记录不等于旧密登录被拒 |
| delete-unattributed-feedback | **配置消（半）**。G7 口径实现：只删 contact 与已核验身份全等的我方副本，其余保留计数，已投递邮箱副本匿名保留披露 | forum feedback.jsonl 路径/读权限配置（QFEXT_UNATTRIBUTED_FEEDBACK_FILE）+ 已核验邮箱源接线（现组装只传 username，未核验 contact 邮箱不作归属证明） |
| unbind-devices | **未消（生产）**。G3 单事务夹具端口已接（QFEXT_LICENSE_CLOSE_DIR），隔离实测设备槽位/反向归属清、共享保留 | 冻结模块独立变更包在 license-core 内落 closeLicenseAccount（不动冻结字节的规格夹具已备，落码另批）+ points 单写者协调 + 存量 subject 迁移；直改 state.json 文件绕 lic 内存单写者，禁止 |
| void-entitlements | **未消（生产）**。同上单事务：积分清零、未决兑换取消计数、Pro 作废不恢复保全余额，隔离实测 | 同 unbind |
| clear-freeze-bans | **未消（生产）**。freeze-purge 夹具端口已接（QFEXT_FREEZE_PURGE_DIR），subject+operationId 清、共享保留、审计哈希墓碑语义隔离实测（既有 6/6） | 生产分仓适配（loginshim freeze/appeals/attempts 与 license state 不在同一目录）+ license 侧残留须 lic 内部方法（冻结独立变更）+ loginshim 写回查围栏 |
| detach-retained | **未消（生产）**。history-unlink 夹具端口+policy 定版 retain-audit 已接（QFEXT_HISTORY_UNLINK_DIR+密钥文件），留金额/时间/标识哈希、账号解绑，隔离实测（既有 19/19） | 生产逐仓适配器（orders/pay-ledger/license/points/journal 分仓）+ lic/points 单写者协调 + 哈希密钥站长侧落位 |

新增第 19 项 device-fingerprint（A 真删）：治理表与
DELETION_CHECKLIST 同步扩 19 项，AUTHORITY_GAPS 清零；
五端口（license 设备归属/台账设备行/积分设备/LEA 绑定/控制台
节点）齐才 available，生产五端口未注入，保持
step-unavailable 拦截，不冒充。差：五处落点各出 purge 端口。

## G1/G9/批准口径落点

- G1：createLoginAssertionSigner 已备（loginshim 真验凭据后签发，
  interactive/actor=self 写死，密钥文件站长侧落位不进仓）；
  ext 验签/防重放既有。差：loginshim 进程内挂钩（验密成功→签发
  →ext 登录取消）+ 密钥落位，另案。
- G9：chronyc 探针+签名心跳双证已接 mount（QFEXT_CLOCK_PROBE=
  chronyc + 心跳密钥文件才启用，默认恒不可信）；不用 timedatectl。
  差：生产开开关+密钥落位+心跳周期任务随 armed 批准启用。
- 批准人：口径不变（站长批 armed、噜噜复审、父线落仓绑
  dryListHash≤24h、maxBatch=1、首批专用测试账号）；本分支不签
  批准、不落批准记录、pin 保持 null。

## 测试原始计数

- 新增 test-deletion-steps-wiring.cjs：11/11。
- 注销相关全集（test-deletion-*.cjs + freeze/history/ledger/
  theme/g3/v3）：148 项，145 过，3 败——3 败为
  test-deletion-chat.cjs 缺 libsodium-wrappers，基线 70ce5b4d
  同样 3/3 败，既有环境缺口与本分支无关。
- 脚本型直跑：freeze-purge 6/6、history-unlink 19/19、
  g3-license-close 29/29。
