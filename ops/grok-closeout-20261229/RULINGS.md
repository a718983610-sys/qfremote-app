# 2026-12-29 自决登记

正式验收仍是 0/8。这里的决定只在候选分支 `candidate/grok-closeout-20261229` 里生效。不合 main，不部署。

| 题 | 决定 | 理由 |
|---|---|---|
| 社交清号 | 好友和论坛都走 `account-delete-purge`。两把密钥缺一就 `NOT_ARMED`。失败回 409 或 `ok:false`，不把整单标成已执行 | 上一轮把缺文件当成空图成功，会假报。本轮改回默认全关 |
| 扫掠 | `QFEXT_ACCOUNT_DELETE_EXECUTE=1` 才跑 | 与社交门一致。默认全关，避免没配齐就动资料 |
| delete-account | 不调用 `runMcdbOp('ban')`。步骤 `available()` 为 false，整单因此不开始 | 现成删号通道就是封禁。借删号去封禁被明确禁止。没有另一条不封禁的删库通道，所以不假装账号已删 |
| unbind | 收回密钥后再忘掉本机绑定台账里的哈希 | 两处都算这台设备的绑定。只清一处还留下哈希 |
| Pro | 只调用已有的 `revokePermanentPro` 和 `reclaimAccountKeys`。限时 Pro 仍在就返回 `PRO_STILL_ACTIVE` | 许可核心字节冻结，不能加新的写账函数。收不掉就不报作废完成 |
| 主题 | `purgeTheme` 删档案上的 theme、customIcon、iconId。没有这些字段就记 0，不算失败 | 主题不在许可核心里。空档案没有可删的主题 |
| 过期门槛 | 产品路径仍不因过期拒绝键鼠、快照、连接。过期后换新密钥 | 门槛在密钥设置里，不在健康或过期门上。许可登录判定没有改 |
| api-key-desk | 换钥、额度、说明书仍是同一张桌子。没有额度表就不写上限，不编一个数 | `plan` 存在但表缺失时，显式传入的上限也被忽略 |
| deviceId | 手机不手填设备码。服务端只认设备口令的 sha256，裸哈希，不要求 `node//` 前缀 | 和直接使用口径一致 |
| 真缺件 | 没有 3.0 安装包，没有正式签名 APK，没有 Wine，没有 Flutter，没有不封禁的删库命令，没有 521 分项原件，没有 W-125 原文 | 缺的保持缺，不补假文件 |
| W-125 | 只登记，不改口径 | 仓库里没有这条原文，不能替它改句子 |
| 苹果 | 3.0 的通道只有 Windows、安卓、网页。iOS 标成 3.0.1 | 产品铁律 |
| 时间炸弹 | 绝对日期 `disableAt` 不再生效。只认 `enabledSinceMs + disableAfterMs` | 树里没有找到正在跑的绝对日期炸弹。新规则拒绝把绝对日期当开关 |
| AI | 总开关默认关。没有密钥就不开客服通道 | `ai-config.json` 里 `enabled` 已是 false。分面开关沿用 3.0 的 `ai-switch` |
| K2 六件 | `ai-adapter`、`entitlement`、`guard`、`host-session`、`moderation`、`ops09` 进入本树，外加已有的 gateway 和 wiring | 3.0 上这六件是隔离契约，不是生产通过证明 |
| 521 / 52 | 不销账，不改 31 / 54 / 217，不另造一份带分数的总账 | 仓库没有逐号原件。能跑的证据在本分支测试里，不能冒充原件 |

回滚：`git checkout candidate/backend-remainder-20261228`。本分支提交可以整提交回退。不要回退 `server/ext/license-core.js`，它在本分支没有改。
