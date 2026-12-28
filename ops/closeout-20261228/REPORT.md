# 后端收口记录 2026-12-28

分支 `candidate/backend-closeout-20261228`，基线 `886c7bd89224dfbdf2e7e8775350e16af2ccb439`。
未合并 main，未部署。正式验收仍是 **0/8**。没有真机。下面的“完成”只表示隔离证据通过，不是验收通过。

license-core.js 的冻结 / 44 防护没有改。权限默认仍是全开，没有新的黑白名单。

## 逐项

| 项 | 状态 | 证据 |
|---|---|---|
| 1 网页登录 / 绑定 / 远控入口 | 隔离完成，未上生产 | `entry-contract.js` 的 `decideRemoteEntry`；`app.js` `openSession` 在有 `QFEntry` 时先判登录、归属、离线 |
| 1 API 说明书 | 隔离完成 | 生成走 `POST /license/api/self-api-key/generate`。说明书含账号、device_id、命令清单，密钥只在这一次出现。再次下载不含密钥 |
| 1 Pro 通道 | 隔离完成 | Pro 未选则弹视频/快照；非 Pro 直接快照；过期回快照且 `sameKey=true` |
| 1 反馈同号 | 隔离完成 | `POST /license/api/feedback` 只认会话账号。表单不再跳论坛 |
| 1 改密 | 接口已接 | 我的页改密走 `POST /license/api/account/change-password`。找回邮件通道未在本沙箱跑通 |
| 1 注销 12 项 | 范围已挂上，到期执行未全绿 | login-check 附加 `deletionScope`，不改 `allow`。10 项 purge 里缺 `delete-social` 适配器时，`executeDue` 整单 `NOT_RUN`，不假报完成 |
| 2 file-manifest 76 行 | 隔离完成 | 76 条可修复坏行修完再解析，坏行 0。见 node 测试 |
| 2 静默 MessageBox /SD | 源码完成，未打安装包 | 去掉 `MUI_ABORTWARNING`。`.onUserAbort` 使用 `/SD IDNO`。静默跳过语言框 |
| 2 UninstallString | 源码完成 | 带引号，并写了 `QuietUninstallString` `... /S` |
| 2 USH 白名单 | 头文件已对齐，服务未重编译 | `whitelist.h` = `33107c9c…`，与 `QFUserHelper.exe` 一致。`QFRLEA.exe` 里仍是旧值 `334abe54…` |
| 2 lock 自更新源 | 源码完成，Go 测试未跑 | `update.go` 只允许 `https://app.qfremote.top` 的 `/dl/`。旧地址 `54.248.9.192` 不再放行。本环境没有 `go` |
| 2 覆盖升级残留 | 源码完成，未在 Windows 上跑 | `install-upgrade.ps1` 的 `Clear-StaleResidue` 只清安装目录的 `*.old`、`*.bak`、`MeshAgent*`，不动数据目录 |
| 2 回滚 2.4.4 | 隔离完成 | `planRollback` 只在当前版本新于 2.4.4 且目标就是 2.4.4 时返回 `machine:false` |
| 3 管道桥 / 回执签名 | 隔离完成 | `host-receipt.cjs` 准入后才签发会话密钥。无签名、坏签名拒绝。入队 `blocked:false` |
| 3 伴随进程随包 | 包清单完成，未打 asar | `qfr-companion.js`、`qfr-pipe-bridge.js`、`reconnect-ticket.js`、`reconnect-policy.js` 在 `package.json` `build.files` |
| 4 安卓预检 | 预检脚本跑了，出包没有 | 六变量在本环境缺失，脚本拒绝继续，`signed=false`，没有 `libapp.so`，没有正式签名包 |
| 5 MC 网页面 / main.js | 这两处清了 | `server/webapp` 不再出现 MeshCentral，品牌蓝已换成黑灰金。`main.js` 不再引用 `agent-heal`。`agent-heal.js` 和 `qf-agent-heal.ps1` 仍在包里，因为安装器和原测试还要用，里面仍有旧地址 |
| 5 未验 8 件 | 未逐号补 | 仓库里没有这 8 件的编号清单，没有改名凑数 |
| 5 reconnect-ticket | 已入本分支 | 从 `7108e0ec` 只取出 `windows/reconnect-ticket.js`、`windows/reconnect-policy.js`、`server/ext/lea/RC-04-RECONNECT-TICKET-SPEC.md`。没有合并那棵 3.0 树 |
| 6 陌生人全链 | 只做了能隔离的步骤 | 见下表。没有注册服务器、没有真机、没有支付 |
| 7 521 总账 | 未推进 | 仓库没有这份分项账。未做 31、证据不足 54、已实现未验收 217 都没有改 |
| 8 视频/快照/触控 | 隔离完成，安卓未跑 | 双会话帧不串、帧率夹在 1–30、首帧计时有断言。整屏手势函数拒绝越界。网页触摸会调用它。安卓没有 Flutter，手势测试没跑 |

### 陌生人链（隔离）

| 步骤 | 结果 |
|---|---|
| 注册绑机 | 设备令牌 SHA-256 对上才发密钥。未打到注册服务 |
| 远控触控键鼠剪贴板文件 | 命令清单含 `ui.click`、`ui.input`、`file.read`、`file.write`。没有真会话 |
| API | 说明书一次交付密钥，通过 |
| Pro 邀请积分 | 通道选择通过。邀请积分账本没有在本进程无许可证的情况下跑 |
| 反馈 | 同号写入并通过清除，通过 |
| 改密找回 | 密码规则通过。找回通道未跑 |
| 撤权 | `revokeAccount` 通过 |
| 注销 | 12 项范围返回通过。缺社交删除时不执行 |
| 升级卸载 | 回滚决策和卸载字符串源码通过。没有安装包 |
| 断网重连 | `reconnect-policy` 凭据类立即停，通过。没有断网 |
| 过期降级 | 过期回快照且同钥匙，通过 |
| 四端命令一致 | 网页 `COMMANDS` 与 `COMMAND_ITEM` 键一致。安卓包未编出来，不能做字节级一致 |
| 官网入口 | 我的页仍指向 `https://qfremote.top/` |

## 原始输出

- `ops/closeout-20261228/node-test.txt`：12 项全过
- `ops/closeout-20261228/agent-heal-startup.txt`：109 项全过
- `ops/closeout-20261228/android-prebuild.txt`：退出码 1，六变量缺失，未出包

## BOM（sha256）

| 文件 | sha256 |
|---|---|
| windows/ush/QFUserHelper.exe | 33107c9cb7f9e151386a51a71f6216aa98fbe14379218489d682efeab03d2320 |
| windows/lea/whitelist.h 中的 USH | 同上 |
| windows/lea/QFRLEA.exe | 31c44762d9e2e9acf2a7f826dae31870f44597d3429e7586f385551f8efc6b7e |
| windows/lea/qf-lea-client.exe | 003395d4bad64bde6dc6c41143f6dfcdc21375597047c4525bffa30b4bca98f5 |
| windows/privacy-lock/app/QFLockService.exe | 08a351b2432b97d0492d404769f5f8db903e2d025d51e2f2b4f3b345fbb16518 |
| windows/privacy-lock/app/qf-lockctl.exe | 82fe5e4afc0631e5f648ebe79db93ce0ef0b478925bc3b49c5793b8d7986a34c |
| windows/syshelper/QFSysHelper.exe | aa522257eccf02ce6a6e165c60427254ba93a06c3fb1e09c3dd91ffc1d493b2d |
| windows/main.js | c6b95095d051321cebf938c7b837a361186ff2c2388544e48632fd7eb22b2b0d |
| 安卓 libapp.so | 不存在 |
| 正式签名 APK | 不存在 |

`QFRLEA.exe` 内仍含旧 USH 哈希 `334abe542eda70a23f1c5ab05ca5a5f6c03250fec469a6e2d9347899f24f5d41`，不含新哈希。头文件已改，二进制没重编。

## 缺口（不改分）

1. 正式验收 0/8，本记录不是验收。
2. `delete-social` 没有可调用的删好友/论坛资料接口。因此生产扫掠在 12 项齐之前不会把注销标成已执行。
3. 改密找回、注册服务、邀请积分、支付没有隔离跑通。
4. `QFRLEA.exe`、`QFSysHelper.exe`、锁服务二进制都没按新源码重编。Go 未安装。
5. 安卓六变量未注入，无 Flutter、无 keystore、无 `libapp.so`，不能声称无 Mesh 标记。
6. `agent-heal.js`、`qf-agent-heal.ps1`、安装器里调用它们的段落仍在，旧地址还在那些文件里。`main.js` 已经不再引用。
7. 521 分项账不在仓库。31 / 54 / 217 维持原数，没有逐号补证。
8. 未验 8 件没有编号清单，没有逐件改状态。
9. 没有真机，没有安装包，没有生产部署。
