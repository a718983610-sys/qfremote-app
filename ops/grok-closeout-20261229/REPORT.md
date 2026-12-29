# 收口 2026-12-29

分支 `candidate/grok-closeout-20261229`，从 `f7f0b23f6f912660b44d24158e2c2ed9f0887fe7` 拉出。
没有合并 main，没有部署，没有开合并请求。
正式验收仍是 **0/8**。没有真账号、真订单、真钱。

`server/ext/license-core.js` 相对 `886c7bd8` 无差异。sha256 `fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077`。
正式签名没有改。521 的 31 / 54 / 217 没有改，也没有销账。

## 逐项

| 项 | 状态 | 说明 |
|---|---|---|
| 1 社交两接口 | 候选完成，默认全关 | 好友和论坛增加 `account-delete-purge`，与旧路径共用。双钥缺一返回 `NOT_ARMED`。共享回收失败回 409，不把整单标成已执行。第二次清理同一账号是幂等的 |
| 2 旧五步 | 部分完成 | 解绑会再清绑定哈希。永久 Pro 走已有 `revokePermanentPro`。限时 Pro 收不掉就 `PRO_STILL_ACTIVE`，不假报。主题字段有就删。`delete-account` 不再调用 ban，而且 `available()` 为 false，整单因此不开始。没有另一条不封禁的删库命令 |
| 3 K2 六件 | 文件已入树，契约套件不绿 | 六件是 `qa/k2-prep` 的 ai-adapter、entitlement、guard、host-session、moderation、ops09。这套 16 项通过。知识库提示改成 3.0：两台电脑加两台移动设备，苹果放到 3.0.1。AI 总开关仍是关，没有密钥不开。绝对日期 `disableAt` 不再当开关，只认相对毫秒 |
| 4 裁定 | 已登记 | 见 `ops/grok-closeout-20261229/RULINGS.md` |
| 5 安卓 | 未编译 | 预检退出码 1。没有 Flutter，没有 dart，没有 keystore，没有签名包 |
| 6 Windows | 未实机 | 没有 Wine，没有 makensis。安装器源码仍有自启和 `QFHealAgentMsh`。没有打出同版包 |
| 7 陌生人全链 | 仍是合成 | 同一套隔离步骤还在。没有真邮件、真支付、真会话。宿主 ACK 用临时密钥签过一次，另一账号验签失败。不是验收 |
| 8 反馈同号 | 隔离通过 | 失败时保住调用方给出的编号。补正后仍是这个号。重复提交不另编号 |
| 9 额度 | 不编数 | 没有额度表时上限是空，即使调用方塞了数字也不采用 |
| 10 官网 | 未改线上 | 下载门拒绝把缺字节的 3.0 包标成已发布。iOS 返回 `IOS_LATER`。W-125 原文不在仓库，只登记、不改口径。线上仍是 2.4.4 真文件，这一轮没有替换 |
| 11 MC | 未切流，未删本体 | 网页三文件没有 MeshCentral，没有那四个蓝。agent-heal 仍在安装器调用链和 `windows/agent-heal.js`。没有 asar |
| 12 521/52 | 未销账 | 没有逐号原件。没有把隔离测试写成原件 |

## 测试

- `ops/grok-closeout-20261229/node-test.txt`：44 项全过，0 失败。`NODE:0`
- `ops/grok-closeout-20261229/k2-prep.txt`：16 项全过
- `ops/grok-closeout-20261229/k2-gateway.txt`：4 项全过
- `ops/grok-closeout-20261229/k2-contract.txt`：37 项里 12 过、16 失败、9 被取消。失败原因是这套契约按另一份许可行为写的，冻结的 `license-core.js` 不能改去迎合它
- `ops/grok-closeout-20261229/android-prebuild.txt`：六变量 missing，退出码 1
- 44 防护：两个临时许可核心互不相认；许可文件哈希与冻结值相同。没有互冒充

## 指纹

| 文件 | sha256 |
|---|---|
| server/ext/license-core.js | fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077 |
| server/ext/account-delete-gate.cjs | 2c9fff3e8be3a3aa45901a742202924240d2e7b3283e6022f430236cb83abb1f |
| server/ext/server.js | a6afb6beee47bf631d84048c8cb6cea223cea9eacbd30eafc140b5f8b80cc163 |
| server/ext/k2-gateway.js | ed9aa81af8261fabba229e84e53d2b93b05239f033de1f13d1d9de7f08529216 |
| server/k2-wiring/index.js | 7c0ba1b1f72c09cb7937a4a58a65907c70e009f0614665db1e3641af69d684db |

## 未完成

1. 没有 Windows 安装、升级、卸载、回滚的实机，也没有 Wine。
2. 没有安卓编译、触控真机、签名包、宿主注入后的帧转发。
3. 没有不封禁的控制台删号命令。限时 Pro 不能在不改许可核心的前提下作废。
4. K2 契约套件不是全绿。
5. 没有真邮件、真支付、真会话、四端安装包字节。
6. 官网下载没有换成 3.0。
7. 521 没有逐号原件，不能补成销账。
8. 正式验收 0/8。

## 回滚

```
git checkout candidate/backend-remainder-20261228
```

或对本提交 `git revert`。不要回退 `server/ext/license-core.js`，本分支没有改它。
停在这一步。不合并，不部署。
