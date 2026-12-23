# 桥收口与东京部署清单（父线执行）

分支 `bot/qf-bridge-deepcheck-20261223`。接 `6251c2b` 继续，没有新开基线。没有合并 main，没有签名，没有上架，没有改 `server/friends/friends.html`。正式八项验收仍是 0/8。没有真机截图。Windows B2 仍是 `PENDING_PARENT_B2`，不记成绿。

父线验完下面的负向结果和本清单后部署。部署不是本分支已经做完的事。

## 五项桥

| 项 | 结果 |
| --- | --- |
| 旧 assistant 令牌没有 `boundNodeId` | `_routeOpen` 经 `decideOpenGrant` 回 403 `token-unbound`。坏 nodeId 仍先 400。已绑定但不是这台，403 `token-device-mismatch`。 |
| 文件帧和逐键文本 | 控制关闭时 `/text` 是 409 `control-disabled`，不是恒 403，也不是假 200。控制打开后逐键走现有队列。哈希不对是 400 `HASH_MISMATCH`，一帧不发。文件帧先 `acceptChunk` 再进同一队列。`P3_CHAR_INTERVAL_MS` 仍是 20，批间隔 200，文本批上限 40，定时保护 5。 |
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
4. 东京转发。从东京桥的健康口看到会话，确认画面走桥的后端入口，浏览器 QFR 只标辅助。内置通道能用时不要切桥。内置不能用时，父线批一次，只做这一步，做完切回内置，并在记录里写通道名。
5. 自动确认。轻量 ACK 不占每日 agent 次数。主动断开、掐断、撤权不得自动重连。网络断开只建议接回同一台。
6. 画面冻结。同一画面超过 30 秒，审计出现冻结，且 `closesSession` 为 false，会话仍在，`maxSessionMs` 未变。随后真实画面变化应不再把这一帧当冻结。截图源必须是 `SCREENSHOT_NOT_DIRECT`，不能记成直接帧。
7. 权限静默失效。上一拍允许输入，这一拍输入不可用，上报仍说成功且错误为空。审计记 `PERMISSION_SILENT_FAILURE`，会话不因此关闭。
8. 文本和文件负例。错误哈希时期望 400，发送计数不增加。正确的单字文本才进队列。控制开关关闭时期望 409，不是 200。
9. 剪贴板。GET 响应里搜不到正文短语，只有长度和哈希。

八项陌生人验收不因本清单勾完而变成通过。真机记录由父线另写。

## 一并改了什么，以及没改成的

- 可控恢复：`decideKeepalive(state, event, { owner, binding })`。只有 `createHostControlConsent` 发出、并且 `permits('input', binding)` 为真的恢复才是 `controllable: true`、`controlChannel: 'host-consent'`。请求头，包括 `x-qfr-keepalive-control`，不能授权。网关头检查仍要求可控为 false 才放行这次只读恢复。主动断开、撤权、到期即使拿着同意书也不可控。
- API：`POST /license/api/self-api-key/generate`、`GET /license/api/self-api-key/manual`、`POST /license/api/self-api-key/revoke` 挂在扩展服务，要登录。生成响应当次给出秘密和说明书。说明书按账号加设备，不含秘密。盘上 `self-api-keys.json` 只存哈希。现网未部署前不要对东京调用。
- 注销：新申请 `COOLING_MS_DEFAULT` 为 15 天。登录钩子仍是 `deletionGate`，只加标记，不改放行。清理仍是 `executeDue`，只有 `QFEXT_ACCOUNT_DELETE_EXECUTE=1` 才跑。已写入的 `executeAfter` 不改。帮助页写明现网尚未生效。
- 注册：10 秒内超过 8 次，或 10 分钟内超过 40 次，才 429。当日第 6 次失败仍封到次日。没有人工放行。
- 文案：未激活说明、首页购买句、网页和 Windows 关于页改成四档 ¥2／¥6／¥9.9／¥18，没有永久 Pro，2000 积分兑换 7 天 Pro。`PLANS.permanent` 和购买页上的永久普通套餐按钮没有下架。不要说成 SKU 已停售。
- 超限：`admitSession` 只在超过上限时去掉最旧的另一条，不去掉当前这条，也不把多出来的一次扫光。安卓有同口径文件。普通产品页仍是单视图，没有在登录时调用它。不能写成已经会踢掉另一台手机。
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

1. 覆盖文件后，先 `node --check` 覆盖过的每个 js。
2. `sudo systemctl restart qfremote-ext.service`
3. `sudo systemctl restart qfremote-register.service`
4. 桥：只重启第“要部署的文件”里父线已经确认的那一个进程，以及它的 watchdog。没有确认进程之前不要新起一份。
5. 不要重启好友服务。不要 `nginx -s reload`，除非这次也发了 `privacy.html` 且父线确认站点根指向这份文件。

## 部署后验

1. `systemctl is-active qfremote-ext.service qfremote-register.service` 都是 active。日志里没有启动即退出。
2. 未登录调用三条 API 路径，期望 401，响应里没有秘密。
3. 用专用测试账号生成一把密钥：响应里秘密只此一次，说明书含该账号和设备、不含秘密。撤销后再下载说明书期望 404。不要用真实用户的密钥。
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
