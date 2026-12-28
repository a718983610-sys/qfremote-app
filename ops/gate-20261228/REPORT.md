# 判定门与密钥绑定 2026-12-28

分支 `candidate/backend-remainder-20261228`，接在 `ad3caccaa9a8a2165636db7ea9516f590b9d3f0d` 之后。
没有合并 main，没有部署，没有开合并请求。
正式验收仍是 **0/8**。没有真机。隔离通过不是验收通过。

`server/ext/license-core.js` 相对 `886c7bd8` 仍无差异（sha256 `fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077`）。44 防护和冻结许可没有改。
LEA 内核 `admit()` 和 USH 哈希钉没有改，也没有放宽。产品控制门不再调用它。
521 的 31 / 54 / 217 没有改。仓库里仍然没有逐号总账，这一轮没有造一份。

## 判定门登记

键鼠、快照、连接只拒绝一种情况：当前会话不属于已登录账号。下面这些不再拿来拒绝。

| 位置 | 原来 | 现在 |
|---|---|---|
| `server/webapp/entry-contract.js` `decideViewChannel` | 过期强制回快照 | 过期不改通道，`refused=false`。选了视频就还是视频 |
| `server/webapp/app.js` `licenseChannelFacts` | 过期就把 Pro 抹掉 | 不再因为过期字样把 `pro` 改成 false。许可核心自己的 `proActive` 不改 |
| `server/ext/permission-settings.js` `allows` | `ctx.expired` 拒绝键鼠 | 过期不拒绝。用户把开关关掉仍立即停。撤权仍立即停 |
| `server/webapp/tile-plane.js` | 严重 RTT 且块大于 2048 就丢画面 | 帧率仍随 RTT 降到 4。200 块全部收下，`dropped=0`，`refused=false`。另一路会话的瓦片仍丢 |
| `server/ext/product-session/control-gate.cjs` | 无 | `decideControl` 不读健康、新鲜度、过期、回执、白名单、黑名单 |
| `host-receipt.cjs` `admit` | 回执可以拒绝准入 | 控制门不读回执。说明书签名仍在，失败不挡键鼠 |
| `fast-lane-gate.js` | 快车道票据失败回快照 | 控制门不读这张票据。票据模块本身没改 |
| `web-keepalive-policy.cjs` | 断线前排队的输入不重放 | 仍不重放，避免旧事件在重连后误执行。这不是新鲜度拒绝。活的键鼠走控制门 |
| `lea-core.js` `admit` | 白名单外 `ui.click` 为 403 | 内核没改。产品控制门不调用 `admit`。USH 哈希钉还在 |

用户自己的 API 开关仍在，默认全开，绑在密钥上，改完立即生效。一键全开会把这把密钥的分项全部打开。

## 逐项

| 项 | 状态 | 证据 |
|---|---|---|
| 1 判定门 | 产品路径已拆，内核白名单未拆 | 见上表。`decideControl` 在健康差、过期、回执失败、不在白名单、在黑名单时仍 `OWNED` |
| 2 API 设置页 | 页面接上，未上生产站 | 生成密钥后出现「一键全开」和分项开关，POST `/license/api/self-api-key/settings`。关掉只影响这把密钥 |
| 3 密钥绑定 | 隔离通过 | 账号、设备、权限、Pro 标记、额度、说明书在同一条密钥记录上。额度用完返回 `QUOTA` 且 `switchKey=true`，已登录的键鼠仍放行。`replaceKey` 迁设置、同一 `device_id`、额度从 0 重算，旧密钥 `verify` 立即失败。说明书写了换钥五步 |
| 4 Windows 安装包 | 未打包 | 本环境没有 makensis，没有 wine。安装器源码仍写开机项，卸载时删 `Run\QFRemote`，仍有 `QuietUninstallString`。没有安装、升级、卸载、回滚、残留清零的实机过程 |
| 5 安卓签名包 | 未出包 | 预检退出码 1。六变量 missing，`signed=false`，无 APK，无 `libapp.so`。没有 Flutter，没有 dart，没有正式 keystore |
| 6 陌生人全链 | 合成隔离，两步仍是 GAP | 注册落账、模拟支付、改密注入仍在上一轮。找回邮件没发。邀请邮箱模块不在树里。没有真会话。四端字节仍是 GAP。过期步改为不强制快照 |
| 7 521 | 未推进 | 没有逐号账。31 / 54 / 217 不改 |
| 8 MC 未验 8 件 | 未逐号 | 仓库没有这 8 件的编号。没有编造编号 |
| 8 agent-heal 出包 | 仍在安装清单 | `package.json` 的 `build.files` 仍含 `agent-heal.js` 和 `qf-agent-heal.ps1`。`main.js` 不引用它。这一轮没有重打 asar |
| 8 Web 面 | 复扫通过 | `app.js` `app.css` `session.css` `index.html` `entry-contract.js` `tile-plane.js` 无 MeshCentral，无 `#2470E0` `#3F8CFF` `#5B9BFF` `#0B2B5B` |
| 9 反馈 | 仍是同号闭环 | 意见反馈弹窗 POST 后 GET，只对当前账号。没有上到生产站 |
| 9 注销到期结算 | 隔离结算跑通，生产默认仍不跑 | 未设 `QFEXT_SOCIAL_DELETE` 时 9 个其余步骤调用次数为 0，状态 pending。设为 1 且适配器都返回成功后，状态变成 executed。生产环境变量没有打开。没有打到 MeshCentral |
| 10 视频 / 触控 / 过期规格 | 隔离通过，Flutter 未跑 | 双会话不串帧。首帧 180ms。rtt 20 为 30fps。rtt 900 仍活着，4fps，200 块都收下。触控生产绑定源码还在，没有 Flutter。过期不再回快照 |

## 原始输出

- `ops/gate-20261228/node-test.txt`：33 项全过，`NODE_EXIT:0`（收口 12 + 剩余 12 + 直接可用 6 + 本轮 3）
- `ops/gate-20261228/android-prebuild.txt`：六变量 missing，`ANDROID_EXIT:1`
- `ops/gate-20261228/stranger-chain.json`：`formal` 为 `0/8`。改密和四端是 GAP

权限单测 `server/ext/test-permission-settings.js` 打印 `permission-settings: all pass` 与 `permission-store: all pass`。过期上下文不再拒绝键鼠。

## BOM（本轮 sha256）

上一轮未签名二进制没有再替换。指纹仍以 `ops/direct-20261228/REPORT.md` 为准。

| 文件 | sha256 | 说明 |
|---|---|---|
| server/ext/license-core.js | fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077 | 未改 |
| server/ext/product-session/control-gate.cjs | 4cbed1913719725a26232fa5bc63079a997e8327e3d77e6e881ed1b5516cb9aa | 新控制门 |
| server/ext/product-session/api-key-desk.cjs | 8ae97790d60a6b12049b9441d265ba3afb32b244f54e729311b49dccfc00eb15 | 密钥绑设置、额度、换钥 |
| server/webapp/entry-contract.js | 5040d8e0e36e1ce595e7ce77540d129fe07e8c558a6c4efcfcb7055d28c39cfb | 过期规格与换钥步骤 |
| server/webapp/tile-plane.js | b946591b1732c688ad38aeeac3976b4b3bf3c246045acf773d58a1543961c616 | 健康不再丢画面 |
| server/webapp/app.js | 70efb40a542b28c7ae79534667a56599bb4ff4ab3a59a741b70abfa0776cfd7d | 一键全开与换钥 |
| server/ext/permission-settings.js | 2d28599ef6b60c74dfd43800aa8e0278925291f43dfa099525435430d339b350 | 过期不拒绝 |
| 安卓 libapp.so | 不存在 | |
| 正式签名 APK | 不存在 | |
| NSIS 安装包 | 不存在 | |

## 缺口

1. 正式验收 0/8。本记录不是验收。
2. LEA `admit()` 白名单还在。产品控制门不调用它，但内核测试仍预期白名单外设备 403。没有把安全哈希钉拆掉。
3. 快车道票据模块和断线前输入不重放没有删。它们不再充当键鼠拒绝理由。
4. 没有 Windows 安装过程。静默安装、升级、卸载、回滚、残留清零没有实机结果。已进仓库的锁程序和 QFRLEA 仍是未签名交叉编译。
5. 安卓六变量、Flutter、keystore、`libapp.so`、签名 APK 都没有。触控生产绑定没有在 Flutter 里跑。
6. 找回邮件、邀请邮箱、真实支付渠道、真会话没有跑。模拟支付不是收款。四端字节仍是 GAP。
7. 注销生产扫掠默认关闭。隔离里把环境变量打开才能结算。没有打到好友服务和论坛服务。
8. 521 没有逐号账。31 / 54 / 217 维持原数。
9. 未验 8 件没有编号。
10. 没有真机，没有生产部署。父线自行挑件。
