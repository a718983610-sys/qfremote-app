# 后端剩余项记录 2026-12-28

分支 `candidate/backend-remainder-20261228`，从 `8b0c1a77641d8b2340e3e8266dcd2f518ff3806f` 拉出。
基线仍是 `886c7bd89224dfbdf2e7e8775350e16af2ccb439`。未合并 main，未部署，未开合并请求。
正式验收仍是 **0/8**。没有真机。下面的“隔离通过”不是验收通过。

`server/ext/license-core.js` 相对基线无差异（sha256 `fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077`）。
权限默认仍全开。没有新增产品黑白名单。LEA 准入白名单没有放宽。

521 分项账仍不在仓库。未做 31、证据不足 54、已实现未验收 217 都没有改。

## 逐项

| 项 | 状态 | 证据 |
|---|---|---|
| 1 登录 / 设备 / 远控 / 过期规格 | 隔离通过，未上生产 | `decideRemoteEntry` 与 `decideViewChannel`。过期且选择 video 时通道仍是 snapshot，`sameKey=true`，不再询问 |
| 1 API 说明书服务端回执 | 隔离通过 | 生成说明书用 `signManualDelivery` 签名，`parseHostReceipt` 验过。再次下载不含密钥，第二次回执 `shownOnce=0`。未设 `QFR_HOST_RECEIPT_SECRET` 时 HTTP 响应不附加回执 |
| 1 Pro 选 video 后瓦片 | 隔离通过 | `tile-plane.js` 在 `openSession` 写入 `QF_SESS_CTX` 后调用 `attachSession`。snapshot 拒绝瓦片。两路会话不串帧 |
| 1 反馈同号 | 仍隔离通过 | 陌生人链反馈步只记当前账号 |
| 1 注销 12 项 + 权威时间 | 适配器已接，默认扫掠仍不跑 | 申请记录仍写 `authorityAt` / `authoritySource=server-clock`，客户端时钟不参与。纯函数去掉该账号的好友边、申请、拉黑和会话，活跃共享标成 `revoked`。论坛作者改成 `deleted-account`，标题和正文保留。`available()===false` 时其余 9 个清除步骤调用次数为 0，申请仍 pending。只有 `QFEXT_SOCIAL_DELETE=1` 之后同一单才执行成功。生产默认不设这个变量 |
| 2 file-manifest 76 行 | 仍隔离通过 | 收口测试复跑，坏行 0 |
| 2 静默 MessageBox /SD | 源码仍在，未打安装包 | `/SD IDNO` 仍在 |
| 2 USH 白名单 | 头文件对齐，服务未重编译 | 头文件与 `QFUserHelper.exe` 同为 `33107c9c…`。`QFRLEA.exe` 仍含旧值 `334abe54…`，不含新值 |
| 2 lock 自更新源 | Go 测试通过 | `go test ./internal/core/` 9.165s，`ok`。源只允许 `app.qfremote.top` 的 `/dl/` |
| 2 卸载字符串 / 残留 / 回滚 | 源码与隔离决策仍在 | 回滚目标只接受 2.4.4，`machine:false`。没有 Windows 安装过程 |
| 2 QFLockUI / updater 重编 | 交叉编译成功，不是正式签名包 | 见 BOM。没有替换 `app/` 里的旧二进制 |
| 3 管道桥 / 非阻塞输入 | 隔离复测通过 | 100 次入队 `blocked:false`，下一轮 drain 100 条 |
| 3 会话密钥接 LEA 准入 | 隔离通过 | `issueAfterLeaAdmit` 在 `lea-core.admit` 成功后才签发。准入失败时 `LEA_DENY`，不签发 |
| 3 parseHostReceipt | 隔离通过 | 联测回执验签通过 |
| 3 伴随进程随包 | 清单仍在，未打 asar | `build.files` 仍含 companion 与 pipe bridge |
| 4 安卓预检 | 预检跑了，出包没有 | 六变量缺失，退出码 1，`signed=false`，无 APK，无 `libapp.so` |
| 4 触控生产绑定 | 源码接上，Flutter 未跑 | `_composeTouch` 走 `bindProductionTouch`。非 release、`fixture-`、`test-` 会话返回空门。直接构造 `QfrTouchGate` 的测试没改 |
| 5 未验 8 件 | 未逐号补 | 仓库没有这 8 件的编号清单 |
| 5 Web 面 | 复扫通过 | `app.js` `app.css` `session.css` `index.html` `entry-contract.js` `tile-plane.js` 无 MeshCentral，无 `#2470E0` `#3F8CFF` `#5B9BFF` `#0B2B5B` |
| 5 main.js 摘 agent-heal | 仍摘除 | 启动注释改为 3.0.0，不再把 2.4.4 旧地址修复写成活路径。`agent-heal.js` 仍在包内 |
| 5 reconnect-ticket | 仍在本分支 | 没有合并 3.0 树 |
| 5 版本对齐 | 源码对齐 | `package.json` 3.0.0、`build-info.json` 3.0.0、`VIProductVersion` 3.0.0.0、安装器首行改为 v3.0.0 |
| 6 陌生人全链 | 隔离走完，两步明确 GAP | 见下表。没有注册服务、邮箱、支付、真会话 |
| 7 521 | 未推进 | 没有分项账，分数不改 |
| 8 双会话 / 动态帧率 / 首帧 / 弱网 | 隔离通过 | 首帧 180ms。rtt 20 → 30fps。rtt 900 喂 200 块，4fps，有消费也有丢弃，平面仍在，另一会话计数为 0 |
| 8 整屏触控 | 网页隔离通过，安卓未跑 | 网页 `touchpadGesture`。安卓新增 `qfrFullScreenTouchpad`，没有 Flutter |
| 8 RTT 与 7 次 admit | 隔离通过 | `tools/qfr-cohort/lea-rtt-joint.cjs` 退出码 0。阈值与 `quality-core` 的 150/300/800 一致 |

### 陌生人链

| 步骤 | 状态 | 说明 |
|---|---|---|
| 注册绑机 | ISOLATED | 令牌 SHA-256 对齐才发密钥。没打注册接口 |
| 远控触控键鼠剪贴板文件 | ISOLATED | 命令清单含 `ui.click` `ui.input` `file.read` `file.write`。没有真会话 |
| API | ISOLATED | 密钥只在第一次说明书 |
| Pro 邀请积分 | ISOLATED | 内存里的 Pro 视频选择和服务器时钟签到。邀请邮箱和支付没打 |
| 反馈 | ISOLATED | 同号写入，声称他号被拒 |
| 改密找回 | GAP | 强度规则通过。找回邮件没发 |
| 撤权 | ISOLATED | `revokeAccount` 后说明书不可再下 |
| 注销 | ISOLATED | 12 项范围和服务器时钟。`delete-social` 已实现，默认不武装，扫掠仍不跑 |
| 升级卸载 | ISOLATED | 回滚决策。没有安装包 |
| 断网重连 | ISOLATED | 网络可重试，凭据类停止。没有拔网 |
| 过期降级 | ISOLATED | 回快照且同钥匙 |
| 四端一致 | GAP | 网页命令与服务端 `COMMAND_ITEM` 一致。安卓和 Windows 包没在这里编出来 |
| 官网入口 | ISOLATED | `https://qfremote.top/` |
| 权限默认全开 | ISOLATED | `master` 仍为开 |

### LEA admit 七次调用（隔离，不是七项验收）

| 调用 | 结果 |
|---|---|
| ui.click，钥匙有效 | ok |
| 未知命令 | 400 `VALIDATION` |
| 空钥匙 | 401 `QFR_API_KEY_REVOKED` |
| 不在白名单 | 403 `QFR_DEVICE_NOT_WHITELISTED` |
| 钥匙设备域不一致 | 403 `QFR_SCOPE_DENIED` |
| `script.run` 无 dangerous scope | 403 `QFR_SCOPE_DENIED` |
| 吊销后的钥匙 | 401 `QFR_API_KEY_REVOKED` |

成功的那一次之后才签发桥侧会话密钥并验签。失败结果不签发。

## 原始输出

- `ops/remainder-20261228/node-test.txt`：24 项全过，`NODE_EXIT:0`（收口 12 + 本轮 12）
- `ops/remainder-20261228/agent-heal-startup.txt`：109 项全过，`HEAL_EXIT:0`
- `ops/remainder-20261228/go-update-test.txt`：`ok qfremote/qflock/internal/core` 9.165s，`GO_TEST_EXIT:0`
- `ops/remainder-20261228/android-prebuild.txt`：六变量 missing，`ANDROID_EXIT:1`
- `ops/remainder-20261228/lea-rtt-joint.json`：`JOINT_EXIT:0`
- `ops/remainder-20261228/stranger-chain.json`

Go 是本沙箱下载的 `go1.27.1 linux/amd64`。`CGO_ENABLED=0 GOOS=windows GOARCH=amd64`。

## BOM（sha256）

| 文件 | sha256 | 说明 |
|---|---|---|
| windows/ush/QFUserHelper.exe | 33107c9cb7f9e151386a51a71f6216aa98fbe14379218489d682efeab03d2320 | 未重编 |
| windows/lea/whitelist.h 中的 USH | 同上 | 与助手字节一致 |
| windows/lea/QFRLEA.exe | 31c44762d9e2e9acf2a7f826dae31870f44597d3429e7586f385551f8efc6b7e | 未重编，内含旧 USH |
| windows/lea/qf-lea-client.exe | 003395d4bad64bde6dc6c41143f6dfcdc21375597047c4525bffa30b4bca98f5 | 未重编 |
| windows/privacy-lock/app/QFLockService.exe | 08a351b2432b97d0492d404769f5f8db903e2d025d51e2f2b4f3b345fbb16518 | 未重编 |
| windows/privacy-lock/app/qf-lockctl.exe | 82fe5e4afc0631e5f648ebe79db93ce0ef0b478925bc3b49c5793b8d7986a34c | 未重编 |
| windows/privacy-lock/app/QFLockUI.exe | 712a6d89f6ca2a93917aa0c7c506af7725ea83b957c0a119f6d0db84d6dbc84a | 仓库里的旧字节，未被本次替换 |
| windows/privacy-lock/app/qf-lockupdater.exe | 2fc4bb6d41f18a0c2f68564e4e3be56592d36a3eab4eb0e9c3d7c38453e07290 | 仓库里的旧字节，未被本次替换 |
| 本次交叉编译 QFLockUI.exe | 8cc5fc841396ef7bae9b9ba2a6f7b5554e6e8346b9953a2224e378178d55c36b | 5563392 字节，未签名，不在仓库 app/ 内 |
| 本次交叉编译 qf-lockupdater.exe | 7616db9f874f7a2115922effcefadda96cf882c2dcc48d87aed47fcff5a1f9df | 4493824 字节，未签名，不在仓库 app/ 内 |
| windows/syshelper/QFSysHelper.exe | aa522257eccf02ce6a6e165c60427254ba93a06c3fb1e09c3dd91ffc1d493b2d | 未重编 |
| windows/main.js | 76366403d650fef77c29a63b63c86c00df6f6433d1094266bc8a48d66958d47c | 本轮改过启动注释 |
| windows/installer.nsi | 4ca0f5fb6a605bef7eda26d871cde321f7f4b233606de81e41fee857d7688369 | 首行改为 v3.0.0 |
| windows/package.json | 9cf281a0643cfb6d419809c2fe866dbc42e6e6536dab872660b06c10feac4e1a | version 3.0.0 |
| windows/build-info.json | 79570602d3ffa24c136752cddd0fcbbbd5a8157621cbeef1bc66baaf0c65428c | version 3.0.0 |
| server/webapp/app.js | 51345585ef9879fc2a58070fc3b9b4cb644ba1c153a53c5106f9333770bd86e1 | 接了瓦片 |
| server/webapp/tile-plane.js | 662a4c9050fec08cd6a681df6f99fd5275927e8015dd964d137ddc3383c8bedd | 新文件 |
| server/ext/server.js | 606b12af8533f0d2378bd5522672c1936366f37ca1d6cdb0b0f8d6afaf39e3cf | 权威时间、说明书回执，以及默认不武装的 delete-social |
| server/ext/account-social-purge.cjs | 4f1d8709d1412691a76321f1425ff45a9451a29512d043590e4c3f51d915906d | 好友图清除与论坛匿名。不调用 MeshCentral |
| server/ext/account-selfservice-core.js | 2a334f37145cdd0010605f3dc318438d0d7cbde209b9d66b635e0a358d4bd7a7 | `available()===false` 与缺函数一样，整单不执行 |
| server/friends/server.js | 772785d6d70edad9d3e68c9954db9aeed6e46b134f64da885ba55b1aaf7aa349 | 注销路由先 `revokeShare`。失败码 `SHARE_REVOKE`，不拆好友图。本次没有打到 MeshCentral |
| server/forum/server.js | 9e1d6e52b084fd27e6134bfc482dbbe3858ea1a730bc30cf7bd70cf4b7f52460 | 注销路由只匿名作者并删个人资料。封禁清会话仍是另一条路由 |
| 安卓 libapp.so | 不存在 | |
| 正式签名 APK | 不存在 | |

## 缺口（不改分，不冒称验收）

1. 正式验收 0/8。本记录不是验收。
2. `delete-social` 已在仓库里，但默认不设 `QFEXT_SOCIAL_DELETE=1`，`executeDue` 仍整单不执行。好友 HTTP 依赖 MeshCentral 的 `revokeShare`，这次没有打通；部分共享回收成功、后面失败时，已成功的共享保持 revoked，好友图不拆。论坛只把作者改成 `deleted-account`，不删帖。聊天正文不在这项清单里，没有清。武装之后若社交步骤失败，前面已经跑过的清除步骤不会回滚。这不是注销验收。
3. 改密找回邮件、注册 HTTP、邀请邮箱、支付没有跑。
4. `QFRLEA.exe` 与 `QFSysHelper.exe` 没按新白名单重编。
5. QFLockUI 与 updater 只做了 Linux 上的 Windows 交叉编译，未签名，也没有换进 `app/`。锁服务与 lockctl 没重编。
6. 安卓六变量未注入。没有 Flutter、keystore、`libapp.so`。不能声称包内无 Mesh。触控生产绑定和整屏手势没有在 Flutter 里跑。
7. `agent-heal.js`、`qf-agent-heal.ps1` 和安装器里调用它们的段落仍在。`main.js` 不再引用。
8. 521 分项账不在仓库。31 / 54 / 217 维持原数。
9. 未验 8 件没有编号清单。
10. 没有真机，没有安装包，没有生产部署。父线自行挑件。
