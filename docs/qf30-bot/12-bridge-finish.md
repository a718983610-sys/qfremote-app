# 桥收口与东京部署清单（父线执行）

分支 `bot/qf-bridge-deepcheck-20261223`。接 `6251c2b` 继续，没有新开基线。没有合并 main，没有签名，没有上架，没有改 `server/friends/friends.html`。正式八项验收仍是 0/8。没有真机截图。Windows B2 仍是 `PENDING_PARENT_B2`，不记成绿。

父线验完下面的负向结果和本清单后部署。部署不是本分支已经做完的事。没有部署，没有发布。

## 硬伤三处（接 3656c62，同一分支）

| 项 | 代码现在怎么拒绝 |
| --- | --- |
| API 发钥 | `decideApiDeviceGrant` 自己对 `deviceToken` 做 sha256。回声请求里的设备号、对不上这个哈希，都是 `TOKEN_MISMATCH`，不落盘。`proveApiDevice` 先看调用者自己的槽位，再看别人的。别人的设备是 `NOT_OWNED`。槽位里没有是 `UNBOUND`。封禁或 `deviceAccounts.banned` 是 `DEVICE_REVOKED`（先于未绑定）。没有证明函数是 `OWNERSHIP_UNAVAILABLE`。说明书只有账号和设备哈希。秘密只在这一次响应里。`self-api-keys.json` 只有哈希。 |
| 保活可控 | 只认 `createHostControlConsent` 发出的同一设备同意：`binding.device === deviceId` 且 `permits('input')`。不认客户端自报的 `inputReady`。另一台、过期（签发后 120 秒）、`invalidate` 都是 `controllable: false`。没点断开，`network-recovery` 仍是 `resume-same` 回原 `deviceId`。`user-disconnect` 或 `userStopped` 不重连。`replayed: 0`，旧输入丢掉。请求头包括 `x-qfr-keepalive-control` 不能授权。网关只在 `options.hostConsentFor(deviceId)` 给出同意时才可控。 |
| 旧令牌迁移 | `bindNode` 没有文件路径就 `persist-failed`，不在内存里假装已迁移，开会话仍是 403 `token-unbound`。有文件时写入后 fsync，再读回，确认 `id` 和 `boundNodeId` 才算成功。读回不对或写失败会滚回内存绑定。同一文件新建 `TokenStore` 仍读到原设备。文件和返回值都没有明文。 |

没有文件路径的迁移一律失败。生产必须有令牌文件。写失败或读回对不上都不得放行。

## 五段计时（本沙箱，同一条夹具，改前改后）

没有东京 RTT，没有真机。开会话和断线重开量的是 `Outbox.waitAck`：默认 `pollMs` 2000，ACK 在开等 15ms 后追加进 acks 文件。首帧是 16KiB 的 (0,0) 瓦片进 `KvmSession._feedBinary`，到 `onFullFrame`。点击是第二下串行 click。按键是同一批里第二键按下之前的间隔。改前 ACK 各 1 次；点击和按键改前各 3 次中位。改后 ACK 各 3 次中位，点击和按键各 5 次中位。

| 段 | 改前 ms | 改后 ms | 降了 ms | 还剩什么 |
| --- | ---: | ---: | ---: | --- |
| 开会话（notify-ACK） | 2002.087 | 15.757 | 1986.330 | 夹具里那 15ms 是故意晚到的 ACK。本地唤醒大约 0.8ms。设备连接和东京转发没量，不写已提速。 |
| 首帧（本地拷贝） | 0.086 | 0.095 | 没有 | 差 0.009ms，当噪声。不写已提速。瓶颈在瓦片从设备到达之前。热路径没有为了“丢旧帧”再插一队。 |
| 点击反馈（第二下） | 205.695 | 0.073 | 205.622 | 旧的 200ms 批间隔和 5ms 守卫已去掉。剩下是 down+up 两次本地发送。到真机的链路没量。 |
| 按键回显（第二键） | 25.311 | 0.018 | 25.293 | 旧的 20ms 字间隔已去掉。队列仍串行。失败发送不自动重发（测过一次 `SEND_FAILED` 只发出 1 帧，结局 `UNKNOWN_OUTCOME`）。 |
| 断线重开（会话已清，再等 ACK） | 2003.163 | 15.930 | 1987.233 | 和开会话是同一处唤醒，不是又少了一跳。 |

会话还在时，`decideKeepalive('network-recovery')` 改前约 0.005ms，改后中位 0.007ms。本来就到底，不写提速。传输还在时 `resumeLiveTransport` 不握手，这次 0.056ms；改前这条不是那 2000ms（桥上已有会话时第二次 open 仍是 409，不进 ACK）。截图源仍是 `SCREENSHOT_NOT_DIRECT`。拥堵时车道丢掉旧帧、输入先于画面排空，这是行为测试，没有算进首帧。帧率随 RTT 从 30 降到 4，本表没有把它写成某一段的提速。鼠标移动节流仍是 50ms，不在这五段里。东京转发少一跳没有路径可量，不写已经少了。父线在东京看桥前面还有没有多出来的反代，能去掉才去掉。

## 本批还改了什么，以及仍红的

- 新购永久普通套餐已下架。`createOrder('permanent')` 和公开的 `grantPurchase(..., 'permanent')` 抛 `plan-retired`，而且抛在作废按天密钥之前。付款单 `orders-core` 回 `PLAN_RETIRED`，不建待支付单。旧的待审永久单在一审发放时也回 `PLAN_RETIRED`，不把按天密钥作废。`PLANS.permanent` 还在，已持有的旧钥仍能解析。测试要用 `keepLegacyPermanent: true` 才能再发一把历史永久钥。`issueKey` 仍能直接造测试钥，公开的发码路由对 `plan === 'permanent'` 回 400 `PLAN_RETIRED`。
- 在售文案是 1 日 ¥2、7 日 ¥6、30 日 ¥9.9。¥18 不是新的永久档。没有普通永久 Pro。2000 积分仍是 7 天 Pro。官网价格页第四格是“已下架”，不是购买按钮。购买页默认 30 日。控制台发码下拉不再列出永久。
- 网页内置购买卡 `server/webapp/app-5018ec7b.js` 仍写着永久套餐。本批不改这包。不要说成应用内卡片已经下架。会员对比页（网页 `index.html`、Windows `about.html`、安卓 `me_page.dart`）仍是原来的四价句子，本批没改那三份对照，避免把已经对不齐的对照测再改散。
- 安卓产品页 `product_native_page.dart` 在打开和关闭当前这一台时调用 `admitSession`。`_localViewCap` 是 1。超限只关掉被点名的那一个旧视图，页面仍是一张画面。`qfr_session_admission.dart` 已在仓库里，这一批把它补进 `tools/qfr-cohort/android-product/files.txt`，否则编译阶段找不到这个文件。没有父线的六个 `QFR_NATIVE_*` 值，普通入口仍进不可用页。这不是多台真机通过。上一轮 Android CI 就是因此失败的。
- 反馈表单见 `12-feedback-deploy.md`。没有部署。
- Windows 自动绑机见 `13-windows-autobind.md`。状态红。
- 注销执行器仍默认关。不要把 `QFEXT_ACCOUNT_DELETE_EXECUTE` 设成 `1`。
- 正式验收 0/8。17 个图位仍未拍。Windows B2 仍是 `PENDING_PARENT_B2`。

## 真机项（父线做，本分支不代做）

1. 白名单里整段相等的 `nodeId`，格式 `^node//[A-Za-z0-9@$]{8,}$`。不在名单里，即使令牌已绑定，开会话应 403 `node-not-whitelisted`。
2. 设备自己读出的 `nodeId` 与令牌 `boundNodeId` 逐字相同。不同则 403 `token-device-mismatch`。
3. 未迁移的旧 assistant 令牌 403 `token-unbound`。迁移写盘后重启桥进程，同一把秘密仍只放行这一台。写盘失败的演练应仍是 403，明文不出现在日志里。
4. 东京桥健康口看得到会话。画面走桥的后端入口。浏览器 QFR 标辅助。内置能用时不要切桥。内置不能用时父线批一次，做完切回内置，记录里写通道名。
5. 主动断开、撤权、同意过期都不可控。网络断开只接回同一台。服务端不认客户端自报的 `inputReady`。父线在真机上确认恢复后真的能输入。掉线前的输入不得补发。
6. API：测试账号加这台已绑定设备的设备码。哈希对上才发钥。用另一账号、解绑后、封禁后各发一次，三次都不得收到秘密。盘上 `self-api-keys.json` 搜不到秘密和设备码明文。
7. 画面冻结超过 30 秒只记审计，`closesSession` 为 false。截图源是 `SCREENSHOT_NOT_DIRECT`。
8. 八项陌生人验收的截图仍未拍。拍完之前保持 0/8。

## 本批要部署的文件

在上一节桥和扩展文件之外，加上：

- `server/ext/orders-core.js`
- `server/ext/license-pages.js`
- `server/ext/page.js`
- `server/ext/home-page.js`
- `server/loginshim/server.js`（只改了两句购买文案。父线若这次不发登录垫片，就不要重启它，文案留到下次。）
- `windows/license.js`（客户端文案。不随东京服务重启生效。未签名，不上架。）
- `website/official/index.html`
- `website/official/pricing/index.html`
- `android-app/lib/ui/product_native_page.dart`（要进安卓包才生效。这次 CI 只说明编译，不是上架包。）

不要部署：`server/friends/friends.html`、Windows 安装包、Android 正式包、任何密钥或邮箱。

## 备份

1. 记下待部署 SHA、`systemctl show qfremote-ext.service qfremote-register.service -p FragmentPath,ActiveState,MainPID`。桥进程的 cwd 和 pid 由父线在东京找出来再记。漂移表没有桥的单元名，不要新猜一个。
2. 复制这些文件到服务器上的 `.bak-<旧SHA>`，权限不要放宽，不进 git：
   - 桥令牌库（父线找到的那个文件，不是仓库里的夹具）
   - `/opt/qfremote-ext/data/self-api-keys.json`（没有就记“不存在”）
   - `/opt/qfremote-ext/data/account-selfservice.json`
   - `/opt/qfremote-license/state.json`（永久套餐闸门上线前的账本）
3. 复制即将覆盖的线上 js 和两份官网 html 到同目录 `.bak-<旧SHA>`。

## 重启

1. 覆盖后对每个改过的 js 跑 `node --check`。
2. `sudo systemctl restart qfremote-ext.service`
3. 这次改了 `server/register/server.js` 才重启 `qfremote-register.service`。本批硬伤没有改注册逻辑。若线上注册文件与仓库一致，不要为了本批重启它。
4. 桥：只重启父线已经对上 cwd 的那一个进程和它的看门狗。没对上之前不要新起一份。
5. 登录垫片只有在本批确实覆盖了 `server/loginshim/server.js` 时才重启那个现有单元。不要为了文案去动好友服务。
6. 不要重启好友服务。不要改 `server/friends/friends.html`。官网 html 覆盖后，父线确认站点根指向这份文件再 `nginx -s reload`。没有覆盖官网就不要 reload。

## 部署后验

1. `systemctl is-active qfremote-ext.service` 是 active。若重启了注册或垫片，那几个也是 active，且没有启动即退出。
2. 未登录调用三条 API，期望 401，响应里没有秘密。
3. 负例四条，用测试账号，不要用真实用户的设备码：别的账号的设备、未绑定设备、封禁后的设备、设备哈希和令牌对不上。四条都不得返回 `secret`。一条对得上的才返回一次秘密。说明书里有账号和设备哈希，没有秘密，没有设备码明文。撤销后再下载说明书期望 404。
4. `QFEXT_ACCOUNT_DELETE_EXECUTE` 不是 `1`。不要为了验证去打开它。
5. 测试账号新下永久单，期望失败，码是 `plan-retired` 或 `PLAN_RETIRED`。该账号已有的按天密钥生命周期不得变成 `revoked`，事由不得是 `upgrade-permanent`。
6. 购买页和官网价格页看不到“终生免费更新”这种在售永久句。第四格是已下架。应用内那张旧购买卡本批可以仍显示永久，记下来，不要说成已经改掉。
7. 桥按上面真机项 1 到 4。内置可用时通道记录写内置。
8. 帮助页没有邮箱。反馈进程没有被本批启动。

## 回滚

1. 用 `.bak-<旧SHA>` 覆盖回去。桥、扩展、垫片、官网各回各的。没重启过的服务不要重启。
2. 重启刚才重启过的同样几个单元和桥进程。
3. 不要删除 `account-selfservice.json`，不要改已经写出的 `executeAfter`。回滚后确认 `QFEXT_ACCOUNT_DELETE_EXECUTE` 仍不是 `1`。
4. `self-api-keys.json` 只含哈希。回滚代码后可以留着，也可以改名为 `.held`。不要把它拷进仓库。令牌库用备份覆盖回去。不要在回滚时打印令牌明文。
5. `/opt/qfremote-license/state.json` 若本批部署后没有新的永久发钥，就不必用账本备份覆盖。若父线误发过，先停扩展服务，再把账本备份覆盖回去，然后启动。不要手改账本。
6. 回滚后重复部署后验的 1、2、5。未迁移令牌应回到父线备份时记下的旧行为。


## 五项桥

| 项 | 结果 |
| --- | --- |
| 旧 assistant 令牌没有 `boundNodeId` | `_routeOpen` 经 `decideOpenGrant` 回 403 `token-unbound`。坏 nodeId 仍先 400。已绑定但不是这台，403 `token-device-mismatch`。 |
| 文件帧和逐键文本 | 控制关闭时 `/text` 是 409 `control-disabled`。控制打开后逐键走同一串行队列，不再插入 20ms/200ms。哈希不对是 400 `HASH_MISMATCH`，一帧不发。文本批上限仍是 40。失败不自动重发。 |
| 冻结和权限静默失效 | 健康节拍只记审计，`closesSession: false`。不改 `maxSessionMs`、`idleTimeoutMs`、租约或 `closeRequired`。截图来源记 `SCREENSHOT_NOT_DIRECT`，不当成直接画面。 |
| 剪贴板 GET | 无 `text`。有 `bodyIncluded: false`、`compat: text-field-removed`、`clipboard.bytes`、`clipboard.sha256`、`clipboard.version`、`clipboard.origin`、`clipboard.present`。 |
| 真机前检查 | 见下文。父线按条做。本文件不代替真机。 |

## 已发令牌迁移

`migrateIssuedToken(store, { id, nodeId })` 在 `server/assistbridge/src/bridge-grant.js`。

1. 先备份令牌库文件。不要把明文令牌打进日志、工单或本仓库。
2. nodeId 必须匹配 `^node//[A-Za-z0-9@$]{8,}$`。连字符不合格。必须是这台设备自己的 id，并且在白名单里。
3. 只迁移 assistant 或 view。`bindNode` 不轮换秘密。已经绑到别的设备会回 `already-bound-elsewhere`，不要强行改。
4. 找不到 id 是 `NOT_FOUND`。迁完再用原秘密开会话：对的设备放行，别的设备 403。没迁移的旧 assistant 令牌继续 403 `token-unbound`。
5. 夹具侧：MG-09 在开会话前对自己生成的令牌做了同一次迁移。这不表示生产令牌已经迁过。

## 剪贴板调用方

- 还在读 `json.text` 的会得到 `undefined`。改读 `json.clipboard.bytes` 和 `json.clipboard.sha256`。
- 写入仍是 POST `{ text }`。响应不回正文。调用方自己对送出的 UTF-8 做 sha256，和响应里的 `clipboard.sha256` 比。
- `compat` 为 `text-field-removed` 时，不要再把缺失正文当成故障重试。

## 白名单、nodeId、东京转发、画面冻结：真机前检查

每条都要留下命令输出或审计行。没有输出就停。不要用截图占位。

1. 白名单。读桥配置里的允许节点。目标 `nodeId` 必须整段相等，而且通过上一节的格式。不在名单里时，即使令牌已绑定，开会话也应 403 `node-not-whitelisted`。
2. nodeId。从设备自身读出，不手打一个看起来像的值。和令牌上的 `boundNodeId` 逐字比对。不一致时期望 403 `token-device-mismatch`。
3. 未迁移负例。拿一把没有 `boundNodeId` 的旧 assistant 令牌开会话，期望 HTTP 403，码 `token-unbound`，会话为空。然后按迁移节绑到这台，再开会话。
4. 东京转发。从东京桥的健康口看到会话，确认画面走桥的后端入口，浏览器 QFR 只标辅助。内置通道能用时不要切桥。内置不能用时，父线批一次，只做这一步，做完切回内置，并在记录里写通道名。桥前面若还有一层只为转发存在的反代，能少一跳就少一跳。本分支没有量到这一跳，不要写成已经缩短。
5. 自动确认。轻量 ACK 不占每日 agent 次数。主动断开、掐断、撤权不得自动重连。网络断开只建议接回同一台。
6. 画面冻结。同一画面超过 30 秒，审计出现冻结，且 `closesSession` 为 false，会话仍在，`maxSessionMs` 未变。随后真实画面变化应不再把这一帧当冻结。截图源必须是 `SCREENSHOT_NOT_DIRECT`，不能记成直接帧。
7. 权限静默失效。上一拍允许输入，这一拍输入不可用，上报仍说成功且错误为空。审计记 `PERMISSION_SILENT_FAILURE`，会话不因此关闭。
8. 文本和文件负例。错误哈希时期望 400，发送计数不增加。正确的单字文本才进队列。控制开关关闭时期望 409，不是 200。
9. 剪贴板。GET 响应里搜不到正文短语，只有长度和哈希。

八项陌生人验收不因本清单勾完而变成通过。真机记录由父线另写。

## 一并改了什么，以及没改成的

- 可控恢复：见上面“硬伤三处”。同一设备、未过期、未撤权的宿主同意才可控。不认 `inputReady`。请求头不能授权。恢复不补发旧输入。
- API：三条路由仍挂在扩展服务，要登录。发钥还必须过 `proveApiDevice`。说明书按账号加设备哈希，不含秘密和设备码。盘上只存哈希。现网未部署前不要对东京调用。
- 注销：新申请 `COOLING_MS_DEFAULT` 为 15 天。登录钩子仍是 `deletionGate`，只加标记，不改放行。清理仍是 `executeDue`，只有 `QFEXT_ACCOUNT_DELETE_EXECUTE=1` 才跑。已写入的 `executeAfter` 不改。帮助页写明现网尚未生效。本批不打开执行器。
- 注册：10 秒内超过 8 次，或 10 分钟内超过 40 次，才 429。当日第 6 次失败仍封到次日。没有人工放行。
- 文案：新购永久普通套餐已下架，见上面“本批还改了什么”。不要说成已经部署，也不要说成应用内旧购买卡已经改掉。
- 超限：`admitSession` 只在超过上限时去掉最旧的另一条，不去掉当前这条。安卓产品页现在会在打开和关闭当前这一台时调用它，上限常量是 1。不能写成已经会在真机上踢掉另一台手机。
- 反馈：独立清单是 `12-feedback-deploy.md`。表单没有部署。
- Windows 登录自动绑机：没做。`windows/main.js` 仍是上报设备码再 enroll。没有一条不报设备码、不进人审就上线的路径。下载页继续写现网 2.4.4 不会自动绑定。
- Android 普通入口：没有父线写入的六个编译期值就不装配，仍进不可用页。本批不造 `QFR_NATIVE_GATEWAY` 等六值。
- 17 图位：`08-shot-slots.md` 再数仍是 17，全是待实拍。父线拍，本分支不放图。

## 要部署的文件

桥：

- `server/assistbridge/src/bridge.js`
- `server/assistbridge/src/bridge-grant.js`
- `server/assistbridge/src/kvm.js`
- `server/assistbridge/src/session-channels.js`
- `server/assistbridge/src/tokens.js`
- `server/assistbridge/src/notify.js`
- `server/assistbridge/src/direct-lane.js`
- `server/assistbridge/src/stream-bridge.js`（文件帧依赖它，确认线上副本在）

扩展服务（API、15 天、文案）：

- `server/ext/server.js`
- `server/ext/account-selfservice-core.js`
- `server/ext/account-selfservice-page.js`
- `server/ext/license-core.js`
- `server/ext/home-page.js`
- `server/product-session/api-key-desk.cjs`
- `server/product-session/web-keepalive-policy.cjs`
- `server/product-session/host-control-consent.cjs`
- `server/product-session/gateway.cjs`

注册：

- `server/register/server.js`

对外页面（若这次一起发官网）：

- `website/official/help/index.html`
- `server/nginx/policy/privacy.html`
- `server/webapp/index.html`

不要部署：`server/friends/friends.html`、Windows 安装包、Android 正式包、任何密钥文件。

桥的线上目录不在漂移表里。父线先在东京找出正在跑 `server/assistbridge` 的进程和它的工作目录，再覆盖上面的桥文件。不要猜一条新路径另起一份。

扩展服务线上目录是 `/opt/qfremote-ext/`，单元是 `qfremote-ext.service`，工作目录 `/opt/qfremote-ext`，启动 `/usr/bin/node /opt/qfremote-ext/server.js`。

注册线上目录是 `/opt/qfremote-register/`，单元是 `qfremote-register.service`。

## 备份

1. 记录当前线上版本：`git rev-parse HEAD` 的部署笔记，加上 `systemctl show qfremote-ext.service qfremote-register.service -p FragmentPath,ActiveState,MainPID`。桥进程的 cwd 和 pid 一并记下。
2. 复制令牌库、`/opt/qfremote-ext/data/account-selfservice.json`、若已存在的 `self-api-keys.json`、`/opt/qfremote-license/` 里这次会碰到的账本。备份留在服务器，权限不要放宽。不要把备份提交进 git。
3. 复制即将覆盖的线上文件到同一目录的 `.bak-<旧SHA>`。

## 重启

上面“硬伤三处”的重启节优先。和那里冲突时不要执行下面第 3 步。本批没有改注册逻辑，不要为了硬伤重启 `qfremote-register.service`。

1. 覆盖文件后，先 `node --check` 覆盖过的每个 js。
2. `sudo systemctl restart qfremote-ext.service`
3. 只有这次覆盖了 `server/register/server.js` 才 `sudo systemctl restart qfremote-register.service`。
4. 桥：只重启第“要部署的文件”里父线已经确认的那一个进程，以及它的 watchdog。没有确认进程之前不要新起一份。
5. 不要重启好友服务。不要 `nginx -s reload`，除非这次也发了官网 html 或 `privacy.html`，且父线确认站点根指向这份文件。

## 部署后验

1. `systemctl is-active qfremote-ext.service qfremote-register.service` 都是 active。日志里没有启动即退出。
2. 未登录调用三条 API 路径，期望 401，响应里没有秘密。
3. 用专用测试账号按上面硬伤节的四条负例发钥。四条都不得返回秘密。对得上的那一条秘密只出现一次。说明书含该账号和设备哈希、不含秘密和设备码。撤销后再下载说明书期望 404。不要用真实用户的密钥。
4. 看 `QFEXT_ACCOUNT_DELETE_EXECUTE`。不是 `1` 时，删号扫掠不得删除账号。不要为了验证去打开它，除非备份已做好且只用测试账号。
5. 新的注销申请文案是 15 天。抽一条旧 pending，`executeAfter` 与备份一致。
6. 同一测试机 16 次慢速注册请求不被 429；9 次挤在 10 秒内被 429。不要对生产 IP 打满 41 次。
7. 桥按上一节 1 到 9 做。内置可用时通道记录写内置。
8. 帮助页没有邮箱，注销段写着尚未生效，不会因为打开页面就开始 15 天。

## 回滚

1. 把 `.bak-<旧SHA>` 覆盖回去。桥、扩展、注册各回各的。
2. 重启刚才重启过的同样几个单元和桥进程。
3. 不要删除 `account-selfservice.json`。已经写出的 `executeAfter` 保持。回滚代码后，新申请会重新按旧常量 7 天计算，旧记录不动。
4. `self-api-keys.json` 只含哈希。回滚代码后可以留着，也可以改名为 `.held`。不要把它拷进仓库。
5. 确认 `QFEXT_ACCOUNT_DELETE_EXECUTE` 在回滚后仍不是 `1`，除非父线本来就批准了删除。
6. 回滚后重复“部署后验”的 1、2、5。桥用未迁移令牌应回到父线记录的旧行为。以当时备份的行为为准，不要靠记忆。

## Windows

`tools/win-package-check/b2-companions-sha256.json` 仍是占位。SHA 记 `PENDING_PARENT_B2`。未签名包不是 3.0 阻塞项，也不是通过。父线录到真实校验和之前保持这样。
