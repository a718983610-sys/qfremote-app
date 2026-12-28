# 大包 2026-12-28

分支 `candidate/backend-remainder-20261228`，接在 `43ba4f1bdcbd9ea6c9e69deea4dba9088e2c3a3d` 之后。
没有合并 main，没有部署，没有开合并请求。
正式验收仍是 **0/8**。没有真机。隔离通过不是验收通过。

`server/ext/license-core.js` 相对 `886c7bd8` 仍无差异。44 防护和冻结许可没有改。
521 的 31 / 54 / 217 没有改。仓库里仍然没有逐号总账，这一轮没有造 521 行。

## 逐项

| 项 | 状态 | 证据 |
|---|---|---|
| 1 Windows 安装包 | 未打包 | 没有 makensis，没有 wine，没有 electron-builder 产物，没有 asar。源码仍有开机项、静默卸载字符串。隔离里建了一个临时目录再删掉，残留文件为 0。这不是 Windows 安装过程 |
| 1 agent-heal 清单 | 清单写出，没有出包 | `windows/package.json` 的 `build.files` 含 `agent-heal.js` 和 `qf-agent-heal.ps1`。47 个清单文件都在磁盘上。`asar` 为 false。见 `ops/pack-20261228/agent-heal-manifest.json` |
| 2 安卓签名包 | 未出包 | 预检退出码 1。六变量 missing，`signed=false`。没有 Flutter，没有 dart，没有 keystore，没有 APK，没有 `libapp.so` |
| 2 触控 Flutter | 未跑 | 没有 Flutter。网页触控绑定的原隔离测试仍在 38 项里通过 |
| 3 521 | 未推进 | 没有逐号账。31 / 54 / 217 不改，也没有按号去补 |
| 4 MC 未验 8 件 | 未逐号 | 仓库没有这 8 件的编号。扫到的「未验」是四条说明：LEA 真机未验、USH 真机未验、真机下发未验、双壳聊天点击未验。没有编造成 8 条 |
| 4 Web / asar | Web 复扫通过，asar 不存在 | 六份网页文件无 MeshCentral，无 `#2470E0` `#3F8CFF` `#5B9BFF` `#0B2B5B`。仓库里没有 `.asar` |
| 5 陌生人全链 | 仍是合成隔离 | 没有发找回邮件，没有邀请邮件，没有支付渠道，没有真会话。四端字节仍是 GAP。改密仍是注入校验 |
| 6 反馈 | 同号闭环还在 | 意见反馈弹窗 POST 后 GET。没有上到生产站 |
| 6 注销 | 代码默认会结算，本环境没删账号 | 扫掠除非 `QFEXT_ACCOUNT_DELETE_EXECUTE=0` 否则会跑。社交除非 `QFEXT_SOCIAL_DELETE=0` 否则武装。本地账本不存在就记为空图，不访问 MeshCentral。本进程没有监听，没有生产账号被删 |
| 7 LEA 白名单判定 | 准入不再因名单拒绝 | `admit` 不再返回 `QFR_DEVICE_NOT_WHITELISTED`。不在这把密钥设备域上的设备改报 `QFR_SCOPE_DENIED`。绑定和撤权还在。`isWhitelisted` 辅助函数还在，生成密钥时仍会尝试写入名单，但准入不读它。USH 哈希钉没拆 |
| 8 视频 600 秒 | 时间轴隔离通过，不是挂钟 10 分钟 | 600 个时间点，每点相隔 1 秒。首帧 1000ms。前段 30fps，后段 rtt 900 为 4fps。600 块都收下，会话仍活着。另一路的瓦片没有进这一路。没有真机画面 |
| 9 API 设置页 | 页面接上 | 分项开关、一键全开、额度已用/上限、保存额度、下载说明书、换新密钥并迁移。GET `/license/api/self-api-key/status` 不回密钥明文 |
| 10 官网七页 | 查过，没有换成 3.0 包 | 首页、3.0、更新日志、下载、功能、帮助、价格都是 HTTP 200。抽查字节里没有那四个蓝。下载页指向真实存在的 `QFRemote-Setup-v2.4.4.exe`（122133944 字节）和 `QFRemote-v2.4.4.apk`（54260943 字节）。这里没有 3.0 安装包，所以没有改线上链接 |
| 11 四端一致 | 网页命令与服务端命令一致，包字节仍是 GAP | `entry-contract` 的命令表和 `COMMAND_ITEM` 排序后相同。安卓 Dart 里没有这组 `ui.click` 命令表。Windows 和安卓安装包这一轮没有打出来 |
| 12 122 修复清单 | 没有这份清单 | 仓库里没有 122 条修复编号。安卓 `REFACTOR-LIST.md` 只有 3 个超长文件，而且写明 3.0.0 不拆。没有销假账 |

## 原始输出

- `ops/pack-20261228/node-test.txt`：38 项全过，0 失败，`NODE_EXIT:0`（收口 12 + 剩余 12 + 直接可用 6 + 判定门 3 + 本轮 5）
- `ops/pack-20261228/android-prebuild.txt`：六变量 missing，`ANDROID_EXIT:1`
- `ops/pack-20261228/site-check.json`：七页 200，下载文件是 2.4.4 真文件
- `ops/pack-20261228/agent-heal-manifest.json`：47 个打包输入都在，asar 为 false

`server/ext/lea/test/test-lea.js` 整文件在这台机器上跑不起来：没有生产签名私钥，`recordBinding` 在签发绑定票据时直接拒绝。本轮没有把测试改成临时私钥去冒充那 248 项。白名单断言已改成「不再报白名单」，由本轮第 1 个隔离测试用显式临时签名跑过。

## BOM（本轮 sha256）

| 文件 | sha256 | 说明 |
|---|---|---|
| server/ext/license-core.js | fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077 | 未改 |
| server/ext/lea/lea-core.js | f818d644f5b98106ddf27deffca2b8d623c741c017f4b95e1dba1d8d46e61800 | 准入不再读白名单 |
| server/ext/account-social-purge.cjs | ae8e6eb39f4ac7ab4ac25efc835eeb57f65dbe9d9eedbd244782bccac112ede5 | 本地账本清理 |
| server/ext/server.js | b00483fce42365677a58e24c4385bf984ff75c28c11430a862ab82e477a464cd | 扫掠默认跑，密钥状态接口 |
| server/webapp/app.js | 3c851abf0e74f1a0fc7ea34cdc2dfe7418a1d80c4022b5ab8ab97f81fbb22fcf | 额度、说明书下载、换钥 |
| server/ext/product-session/api-key-desk.cjs | 0d2965074ad9fcd9c952bedc8af3303edd101015500ce0fa263df5c6a4c5fed1 | 列表与额度 |
| 3.0 安装包 | 不存在 | |
| 正式签名 APK | 不存在 | |
| asar | 不存在 | |

## 缺口

1. 正式验收 0/8。本记录不是验收。
2. 没有 Windows 安装、升级、卸载、回滚、残留清零的实机过程。agent-heal 只有清单，没有打进 asar。
3. 安卓六变量、Flutter、keystore、签名 APK、触控 Flutter 都没有。
4. 521 没有逐号账。122 修复清单不在仓库。未验 8 件没有编号。
5. 找回邮件、邀请邮件、真实支付、真会话、四端安装包字节没有。
6. 注销代码默认会跑，但本环境没有启动服务，没有删生产账号。远端好友进程若不用这份本地文件，不会被这里清到。
7. LEA 仍会在生成和绑定时尝试写名单。准入已经不读。签名私钥、撤权、设备域、紧急停控都还在。
8. 600 秒是时间轴，不是挂钟浸泡，也不是真机视频。
9. 官网下载仍是 2.4.4 的真实文件。没有 3.0 包可换上去。
10. 没有真机，没有生产部署。父线自行挑件。
