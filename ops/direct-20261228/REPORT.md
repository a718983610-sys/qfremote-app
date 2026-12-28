# 直接可用这一轮 2026-12-28

分支 `candidate/backend-remainder-20261228`，接在 `ff4ebd601b30d9429a47f70e350b65f37b623d82` 之后。
没有合并 main，没有部署，没有开合并请求。
正式验收仍是 **0/8**。没有真机。隔离通过不是验收通过。

`server/ext/license-core.js` 相对 `886c7bd8` 仍无差异。44 防护和冻结许可没有改。
权限默认仍全开。没有新增产品黑白名单。LEA 准入白名单没有放宽。
521 的 31 / 54 / 217 没有改。仓库里仍然没有逐号总账，这一轮没有造一份。

## 逐项

| 项 | 状态 | 原因 |
|---|---|---|
| 1 安装登录自动绑机 | 源码接上，没有安装过程 | 安装器写入并在卸载时删除 `HKCU\...\Run\QFRemote`。程序启动仍 `openAtLogin: true`。登录后 `device-report` 成功才把设备哈希记入 `bound-devices`，不保存原始设备码 |
| 1 手机同账号点连接 | 隔离通过 | `decidePhoneConnect` 不要求配对码、设备码、端口、插件。电脑离线就停在离线，不改要一串码。没有真手机 |
| 1 没点断开一直连 | 隔离通过 | 网页侧设备离线连续 12 次仍 `retry: true`，`exhausts: false`。主动断开、登录失效、设备从目录消失才停。Windows `holdNetwork(40, network)` 仍重试。没有拔网 |
| 1 API 说明书、撤销、Pro | 隔离通过 | 已绑定的一台电脑不用手填设备码。说明书含 `device_id`、完整命令，密钥只在这一次里面。再次下载不含密钥。撤销后 `verify` 失败。页面写明必须和说明书一起交给 AI，不经站长审批。Pro 过期仍走同一把钥匙回快照。再点一次生成会换新密钥，那是重新生成，不是 Pro 恢复 |
| 2 QFRLEA 对齐新 USH | 重编进包，未签名 | 新 `QFRLEA.exe` 含 USH `33107c9c…`，不含旧值 `334abe54…`，并含从旧程序里取出的同一串公钥。不是 fail-closed 空公钥，也不是 `TEST-UNSIGNED`。没有 Authenticode |
| 2 锁服务 / lockctl / UI / updater | 重编进 `app/`，未签名 | 四个都是 `MZ` 的 Windows 交叉编译。没有替换成签名包 |
| 2 QFSysHelper | 重编进包，未签名 | Zig 对 void 函数 `return 1` 比 gcc 严，编译时只关了这一项警告，源码逻辑没改 |
| 3 安装器真打包 | 未打包 | 本环境没有 makensis、没有 wine。静默卸载字符串和开机项源码在。没有安装、升级、卸载、回滚的实机过程，残留清零没有在 Windows 上发生 |
| 4 安卓六变量与正式签名 | 未出包 | 预检退出码 1，`signed=false`，没有 APK，没有 `libapp.so`。没有正式 keystore，没有 Flutter |
| 5 陌生人全链 | 合成账号隔离，不是真支付真会话 | 注册落账、模拟支付 d30 与 pro30 都返回成功。改密在注入的校验上跑通。找回邮件没发，所以改密步仍是 GAP。邀请邮箱模块不在树里。没有真会话。四端字节仍是 GAP |
| 6 521 总账 | 未推进 | 没有逐号账。31 / 54 / 217 不改，也没有按号去补 |
| 7 MC 未验 8 件 | 未逐号 | 仓库没有这 8 件的编号。没有编造编号 |
| 7 agent-heal 出包 | 仍在安装清单里 | `package.json` 的 `build.files` 含 `agent-heal.js` 和 `qf-agent-heal.ps1`。`main.js` 不引用它。自检 63 项通过 |
| 7 Web 面 | 复扫通过 | `app.js` `app.css` `session.css` `index.html` `entry-contract.js` `tile-plane.js` 无 MeshCentral，无 `#2470E0` `#3F8CFF` `#5B9BFF` `#0B2B5B` |
| 8 反馈同号闭环 | 隔离通过 | `POST` 之后 `GET /license/api/feedback` 只返回当前账号。别人的一条不会出现在这个账号的列表里。没有上到生产站 |
| 8 注销到期扫掠 | 仍默认不跑 | `QFEXT_ACCOUNT_DELETE_EXECUTE` 与 `QFEXT_SOCIAL_DELETE` 都没有设成 1。未武装时整单不执行，不假报完成 |
| 9 视频 / 触控 | 原隔离仍过，Flutter 未跑 | 双会话、动态帧率、首帧、弱网仍由上一轮测试覆盖，本轮 30 项里复跑通过。触控生产绑定源码还在，没有 Flutter |
| 10 过期规格 / 说明书回执 / 瓦片 | 复跑通过 | 过期选择 video 仍回快照且 `sameKey`。说明书回执与瓦片消费测试没有失败 |

## 原始输出

- `ops/direct-20261228/node-test.txt`：30 项全过，`NODE_EXIT:0`（收口 12 + 剩余 12 + 本轮 6）
- `ops/direct-20261228/agent-heal.txt`：63 项全过，`HEAL_EXIT:0`
- `ops/direct-20261228/android-prebuild.txt`：六变量缺失，`ANDROID_EXIT:1`，`signed=false`

陌生人链里合成支付的原文：`Synthetic account registered, pay sim-pay-d30, pro sim-pay-pro30`。这是许可核心的模拟回调，不是支付渠道。

## BOM（sha256）

| 文件 | sha256 | 说明 |
|---|---|---|
| windows/ush/QFUserHelper.exe | 33107c9cb7f9e151386a51a71f6216aa98fbe14379218489d682efeab03d2320 | 未重编。QFRLEA 按这个值对齐 |
| windows/lea/QFRLEA.exe | bcf85aaae74eca79f3b1632ea6bb864ad974864885ff7c72a665db634ee7d183 | 本轮重编，未签名。旧文件是 `31c44762…` |
| windows/lea/qf-lea-client.exe | de1a1ff2ee3f04db53ad71a456fe485c40a0bdc3da4ec9666a737cb179191109 | 本轮重编，未签名。旧文件是 `003395d4…` |
| windows/syshelper/QFSysHelper.exe | 6c9229883ea2f5d57287348f2a111403b5aabe67b860c700decc38687d4d46de | 本轮重编，未签名。旧文件是 `aa522257…` |
| windows/privacy-lock/app/QFLockService.exe | 840b6bd899d10905234fb151f2e3d1e91d6fc66e1140acf03fc7e280e8b080f4 | 本轮重编，11381248 字节，未签名。旧文件是 `08a351b2…` |
| windows/privacy-lock/app/qf-lockctl.exe | 3cc0546b03ddf6b38cf3f1ed70c21f1f4a6bddbf14d13f1e97981d9d6b9cc51d | 本轮重编，11376640 字节，未签名。旧文件是 `82fe5e4a…` |
| windows/privacy-lock/app/QFLockUI.exe | 562fe90d1836654366929bcc57c3e39437cd9729555e6ad7c6bf347ba87c0e6b | 本轮重编，5563392 字节，未签名。旧文件是 `712a6d89…` |
| windows/privacy-lock/app/qf-lockupdater.exe | a3c0aba47a682e501cf2f2d965d0d19d8ca40458faca0d286dee072a92f8093b | 本轮重编，4493824 字节，未签名。旧文件是 `2fc4bb6d…` |
| windows/install-lea.ps1 | 7a6b948a71984c3955cf5ed1f3622ced113aad8bc678305cb799f81acb217b36 | 期望哈希已改到新的三个 exe |
| windows/syshelper/whitelist.json | 28532e698cd820a3776775cf5a32b65bcf5d97d319bec35a4a855e69df914d69 | 与磁盘上的助手和安装脚本一致，`--check` 通过 |
| 安卓 libapp.so | 不存在 | |
| 正式签名 APK | 不存在 | |
| NSIS 安装包 | 不存在 | |

公钥没有新造。新 QFRLEA 写入的是旧 exe 里那串 64 位十六进制公钥 `c2b0d39aa9a549863b9d3b23b5784c482b8c31f534f45487159a165dec77a5e3`。编译器是 Zig 0.14.1 的 `zig cc -target x86_64-windows-gnu`，不是 mingw 发行包。

## 缺口

1. 正式验收 0/8。本记录不是验收。
2. 没有 Windows 安装过程，所以静默安装、升级、卸载、回滚、残留清零都没有实机结果。
3. QFRLEA、QFSysHelper、四件锁程序都没有签名。
4. 安卓六变量、Flutter、keystore、`libapp.so`、签名 APK 都没有。
5. 找回邮件、邀请邮箱、真实支付渠道、真会话没有跑。模拟支付不是收款。
6. 注销生产扫掠默认关闭。社交步骤不武装时不会把注销标成已执行。
7. 521 没有逐号账。31 / 54 / 217 维持原数。
8. 未验 8 件没有编号。
9. 没有真机，没有生产部署。父线自行挑件。
