# 桥收口与东京部署清单（父线执行）

分支 `bot/qf-bridge-deepcheck-20261223`。接 `5a42041` 继续，没有新开基线。三处硬伤和五段计时保持下面的原样。这一轮只把部署清单改成父线能照单执行的步骤。没有合并 main，没有签名，没有上架，没有改 `server/friends/friends.html`。正式八项验收仍是 0/8。没有真机截图。Windows B2 仍是 `PENDING_PARENT_B2`，不记成绿。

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

## 五项桥

| 项 | 结果 |
| --- | --- |
| 旧 assistant 令牌没有 `boundNodeId` | `_routeOpen` 经 `decideOpenGrant` 回 403 `token-unbound`。坏 nodeId 仍先 400。已绑定但不是这台，403 `token-device-mismatch`。 |
| 文件帧和逐键文本 | 控制关闭时 `/text` 是 409 `control-disabled`。控制打开后逐键走同一串行队列，不再插入 20ms/200ms。哈希不对是 400 `HASH_MISMATCH`，一帧不发。文本批上限仍是 40。失败不自动重发。 |
| 冻结和权限静默失效 | 健康节拍只记审计，`closesSession: false`。不改 `maxSessionMs`、`idleTimeoutMs`、租约或 `closeRequired`。截图来源记 `SCREENSHOT_NOT_DIRECT`，不当成直接画面。 |
| 剪贴板 GET | 无 `text`。有 `bodyIncluded: false`、`compat: text-field-removed`、`clipboard.bytes`、`clipboard.sha256`、`clipboard.version`、`clipboard.origin`、`clipboard.present`。 |
| 真机前检查 | 见下文。父线按条做。本文件不代替真机。 |

## 生产三把 assistant 迁移

生产令牌文件的条数会变，不要写死 171，也不要写死某一次点到的 174。现网信封是 `{tokens:[...]}`，哈希字段是 `sha256`。旧夹具才是 `{records:[{plaintextHash}]}`。两种都读。写回时保持原信封：`tokens` 文件仍写 `sha256`，不改成 `plaintextHash`；`records` 文件仍写 `plaintextHash`。明文不进文件，也不进脚本的返回值。

新代码对未绑定的 assistant 一律 403 `token-unbound`。先重启桥、后迁移，会把现网桥锁死。顺序是：先备份，再迁，迁成功才重启桥。条数以第 0 步选定的那一份生产文件为准。staging 的条数不能拿来当生产的 `--expect-count`。

只迁 3 把 assistant。绑定当前这台电脑的 nodeId，并设置到期。到期不得超过 7 天。示例 `--ttl-ms 604800000`（正好 7 天）。不要写成永不过期。到期后开会话是 401 `token-expired`。到期之前父线用同一条命令再迁一次。密钥不轮换。

view 令牌不动。三条 id 里只要有一把 view，脚本回 `view-untouched`，整批不写盘。不要改 view，不要删 view。view 不能拿来开 assistant 会话（`role-forbidden`），这不是把它们迁掉。

其余 assistant 保持未绑定。重启之后它们开会话是 403 `token-unbound`。这是这一批的预期，不是故障。

`migrateIssuedToken` 仍是夹具和 MG-09 的单把绑定，不写到期。生产令牌不要走它。生产只用仓库里的 `server/assistbridge/src/migrate-three.js`，对着第 0 步确认过的生产令牌文件跑。这个脚本不是桥进程的 19 个文件之一，不要把它拷进 `$BRIDGE_SRC`。

命令不接收秘密。不要把令牌明文放进参数、环境变量、日志或本仓库。`--list` 只打印 `id`、`role`、`bound`、`expiresAt`、`boundNodeId`。没有明文，没有 `plaintextHash`。不要把 `--list` 的输出提交进 git。不要 `cat` 令牌文件。

`--expect-count` 必须等于脚本载入的条数，也必须等于这份文件里 `tokens` 或 `records` 数组的长度。不要填 171，也不要填冻结的 174。对不上就停，脚本不写盘，不要重启桥。

迁移失败（含写盘后读回不对）会把内存改动撤回，并把令牌文件恢复成写入前的字节。父线仍要用下面的 `.bak-<旧SHA>` 再覆盖一次令牌文件，再跑一次条数命令，确认条数、角色和 `bound 0` 与备份一致，然后不要重启桥。

## 剪贴板调用方

- 还在读 `json.text` 的会得到 `undefined`。改读 `json.clipboard.bytes` 和 `json.clipboard.sha256`。
- 写入仍是 POST `{ text }`。响应不回正文。调用方自己对送出的 UTF-8 做 sha256，和响应里的 `clipboard.sha256` 比。
- `compat` 为 `text-field-removed` 时，不要再把缺失正文当成故障重试。

## 白名单、nodeId、东京转发、画面冻结：真机前检查

每条都要留下命令输出或审计行。没有输出就停。不要用截图占位。不要把令牌明文贴进记录。

1. 白名单。读桥配置里的允许节点。目标 `nodeId` 必须整段相等，而且通过 `^node//[A-Za-z0-9@$]{8,}$`。不在名单里时，即使令牌已绑定，开会话也应 403 `node-not-whitelisted`。nodeId 从现网白名单和这台设备自己读，不要从 `config.js` 里的默认值手抄。
2. nodeId。从设备自身读出，不手打一个看起来像的值。和令牌上的 `boundNodeId` 逐字比对。不一致时期望 403 `token-device-mismatch`。
3. 未迁移负例。拿一把没有 `boundNodeId` 的旧 assistant 令牌开会话，期望 HTTP 403，码 `token-unbound`，会话为空。三把已迁的，用父线自己保存的秘密开会话，对的设备放行。秘密不要出现在命令行。
4. 东京转发。从东京桥的健康口看到会话，确认画面走桥的后端入口，浏览器 QFR 只标辅助。内置通道能用时不要切桥。内置不能用时，父线批一次，只做这一步，做完切回内置，并在记录里写通道名。桥前面若还有一层只为转发存在的反代，能少一跳就少一跳。本分支没有量到这一跳，不要写成已经缩短。
5. 自动确认。轻量 ACK 不占每日 agent 次数。主动断开、掐断、撤权不得自动重连。网络断开只建议接回同一台。
6. 画面冻结。同一画面超过 30 秒，审计出现冻结，且 `closesSession` 为 false，会话仍在，`maxSessionMs` 未变。随后真实画面变化应不再把这一帧当冻结。截图源必须是 `SCREENSHOT_NOT_DIRECT`，不能记成直接帧。
7. 权限静默失效。上一拍允许输入，这一拍输入不可用，上报仍说成功且错误为空。审计记 `PERMISSION_SILENT_FAILURE`，会话不因此关闭。
8. 文本和文件负例。错误哈希时期望 400，发送计数不增加。正确的单字文本才进队列。控制开关关闭时期望 409，不是 200。
9. 剪贴板。GET 响应里搜不到正文短语，只有长度和哈希。

八项陌生人验收不因本清单勾完而变成通过。真机记录由父线另写。

## 一并改了什么，以及没改成的

- 可控恢复：见上面“硬伤三处”。同一设备、未过期、未撤权的宿主同意才可控。不认 `inputReady`。请求头不能授权。恢复不补发旧输入。
- API：三条路由仍挂在扩展服务，要登录。发钥还必须过 `proveApiDevice`。说明书按账号和设备哈希，不含秘密和设备码。盘上只存哈希。现网未部署前不要对东京调用。
- 注销：新申请 `COOLING_MS_DEFAULT` 为 15 天。登录钩子仍是 `deletionGate`，只加标记，不改放行。清理仍是 `executeDue`，只有 `QFEXT_ACCOUNT_DELETE_EXECUTE=1` 才跑。已写入的 `executeAfter` 不改。帮助页写明现网尚未生效。本批不打开执行器。不设 `QFEXT_ACCOUNT_DELETE_EXECUTE=1`。
- 注册：分支里的 `server/register/server.js` 有 10 秒 8 次、10 分钟 40 次的限速。这一轮不部署注册，不重启 `qfremote-register.service`。现网注册维持原样，直到另一次被点名的部署。
- 登录垫片：分支里的购买文案有改。这一轮不部署 `server/loginshim/server.js`，不重启登录垫片。
- 文案：新购永久普通套餐已下架，见上面“本批还改了什么”。不要说成已经部署，也不要说成应用内旧购买卡已经改掉。官网只改现网页面上的永久套餐那一格，见下面，不要整页覆盖。
- 超限：`admitSession` 只在超过上限时去掉最旧的另一条，不去掉当前这条。安卓产品页现在会在打开和关闭当前这一台时调用它，上限常量是 1。不能写成已经会在真机上踢掉另一台手机。
- 反馈：独立清单是 `12-feedback-deploy.md`。表单没有部署。
- Windows 登录自动绑机：没做。`windows/main.js` 仍是上报设备码再 enroll。没有一条不报设备码、不进人审就上线的路径。下载页继续写现网 2.4.4 不会自动绑定。
- Android 普通入口：没有父线写入的六个编译期值就不装配，仍进不可用页。本批不造 `QFR_NATIVE_GATEWAY`、`QFR_NATIVE_AUTHORITY`、`QFR_NATIVE_DEPLOYMENT`、`QFR_NATIVE_WEB_ASSET_SHA256`、`QFR_NATIVE_MARKER_SHA256`、`QFR_NATIVE_ISSUER_PUBLIC_KEY_SPKI`。这六个不是服务端文件路径。未配置时 native 入口保持 503。`QFR_NATIVE_CONFIG_FILE`、`QFR_NATIVE_SIGNING_KEY_FILE`、`QFR_NATIVE_AUTHORITY_CONFIG_FILE` 是另外三个，只在下面的 staging 演练打出 `native-login-assembly-ready` 之后才可以一起写进生产扩展进程。演练没过就不要写。
- 17 图位：`08-shot-slots.md` 再数仍是 17，全是待实拍。父线拍，本分支不放图。

## 照单部署

找不到正在跑的那一个 `bridge.js` 就停。不要新起第二份。漂移表没有桥的单元名，不要发明一个 systemd 单元。

分支上的 `server/register/server.js` 和 `server/loginshim/server.js` 有改动。这一轮不覆盖它们，不重启注册，不重启登录垫片，不重启好友服务。不改 `server/friends/friends.html`。不部署 Windows 安装包、Android 上架包、任何密钥或邮箱。

### 0. 找出生产桥和 staging 桥

在东京执行。零个就停。有多个也不要因为 `bridge_count !== 1` 就停，先分开。不要新起第二份。只记下 pid 和脚本路径。命令行里若还有别的参数，不要贴进工单。

```
python3 - << 'PY'
import pathlib
hits = []
for p in pathlib.Path('/proc').iterdir():
    if not p.name.isdigit():
        continue
    try:
        parts = [x.decode('utf-8', 'replace') for x in (p/'cmdline').read_bytes().split(b'\0') if x]
    except Exception:
        continue
    scripts = [x for x in parts if x.endswith('/bridge.js') or x.endswith('bridge.js')]
    if scripts and any(x.endswith('node') or x.endswith('/node') or x == 'node' for x in parts):
        hits.append((p.name, scripts[0]))
print('bridge_count', len(hits))
for pid, script in hits:
    print('pid', pid)
    print('script', script)
PY
```

`bridge_count` 可以大于 1。每个 pid 的 `$BRIDGE_SRC` 是它自己的 `script` 目录。后面的桥文件只拷进生产那一个目录。目标写成 `$BRIDGE_SRC/<文件名>`。

从每个 pid 的 `/proc/<pid>/environ` 里只取出 `BRIDGE_CONFIG` 的值（NUL 分隔，别的变量不要打印）。没有这个变量时，配置文件是 `/opt/qfremote-bridge/bridge-config.json`。令牌文件用配置里的 `tokensPath`。读不到就停，不要猜第二份令牌库。

生产桥是父线已经确认的那一份：令牌文件信封是 `tokens`，哈希字段是 `sha256`。staging 是其余进程。两边都有、或者哪一个都对不上这个信封，就停。不要把 staging 的条数抄到生产的 `--expect-count`。不要迁 staging 的令牌文件。重启时只重启确认过的生产桥。

### 1. 备份

记下即将被换掉的线上 SHA，记成 `旧SHA`。再记：

```
systemctl show qfremote-ext.service -p FragmentPath,ActiveState,MainPID,EnvironmentFiles
```

不要为了记录去重启。桥的 pid、`$BRIDGE_SRC`、令牌文件路径一并记下。

下面每个备份都用 `cp -a --preserve=mode`，文件名以 `.bak-旧SHA` 结尾，留在服务器上，不进 git，权限不要放宽：

- 令牌文件。备份后用节点只打条数，不要打印记录：

```
node -e 'const fs=require("fs"); const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const env=Array.isArray(d.tokens)?"tokens":(Array.isArray(d.records)?"records":"unknown"); const rs=env==="tokens"?d.tokens:(env==="records"?d.records:[]); const roles={assistant:0,owner:0,view:0,other:0}; for (const r of rs){ const role=r&&r.role; if(role==="assistant"||role==="owner"||role==="view") roles[role]++; else roles.other++; } console.log("envelope", env); console.log("count", rs.length, "assistant", roles.assistant, "owner", roles.owner, "view", roles.view, "other", roles.other, "bound", rs.filter(r=>r&&r.boundNodeId).length, "expiring", rs.filter(r=>r&&Number.isFinite(r.expiresAt)).length);' "$TOKEN_FILE"
```

  信封不是 `tokens` 就停，这不是生产文件。`count` 就是后面的 `--expect-count`，不要改成 171 或 174。不要打印记录、哈希或明文。预期迁移前 `bound 0`、`expiring 0`。不是这个绑定状态也停，先核对是不是那一份文件。条数对不上或写失败：不改文件，不重启。

- `/opt/qfremote-ext/data/self-api-keys.json`。没有就在笔记里写“不存在”，不要新建空文件。
- `/opt/qfremote-ext/data/account-selfservice.json`
- `/opt/qfremote-license/state.json`
- 下面每一张表里即将覆盖的线上文件。线上还没有的新文件不用备份。

### 2. 桥：全套 19 个 js

父线已经把桥换上并保留。这一轮不要整表重拷。只备份后覆盖本轮改过的两份：`bridge.js` 和 `kvm.js`。其余 17 个保持现在正在跑的那一版。`qf-host-receipt.js` 不在这 19 个里，不要拷进 `$BRIDGE_SRC`。

从本仓库这一次的检出拷贝。拷完之后这 19 个文件名必须都在 `$BRIDGE_SRC` 里。漏一个就不算完成。`ack-budget.js` 不在这 19 个里，不要为了清单去删它，也不要把它算进这 19 个。`migrate-three.js` 也不在这 19 个里。快速通道的权益、回执和真机分账在 [docs/qf30-bot/14-fast-lane.md](14-fast-lane.md)。本表只负责把文件放到会加载它们的目录。

| 源 | 目标 | 动作 |
| --- | --- | --- |
| server/assistbridge/src/bridge.js | `$BRIDGE_SRC/bridge.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/connect-session.js | `$BRIDGE_SRC/connect-session.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/config.js | `$BRIDGE_SRC/config.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/tokens.js | `$BRIDGE_SRC/tokens.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/audit.js | `$BRIDGE_SRC/audit.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/notify.js | `$BRIDGE_SRC/notify.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/replay.js | `$BRIDGE_SRC/replay.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/kvm.js | `$BRIDGE_SRC/kvm.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/frame-assembler.js | `$BRIDGE_SRC/frame-assembler.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/mc-session.js | `$BRIDGE_SRC/mc-session.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/session-channels.js | `$BRIDGE_SRC/session-channels.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/bridge-grant.js | `$BRIDGE_SRC/bridge-grant.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/stream-bridge.js | `$BRIDGE_SRC/stream-bridge.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/direct-lane.js | `$BRIDGE_SRC/direct-lane.js` | 新增 |
| server/assistbridge/src/ws-client.js | `$BRIDGE_SRC/ws-client.js` | 覆盖。线上没有这个文件名才改为新增 |
| server/assistbridge/src/ai-fast-routes.js | `$BRIDGE_SRC/ai-fast-routes.js` | 新增 |
| server/assistbridge/src/fast-lane-gate.js | `$BRIDGE_SRC/fast-lane-gate.js` | 新增 |
| server/assistbridge/src/fast-session.js | `$BRIDGE_SRC/fast-session.js` | 新增 |
| server/assistbridge/src/frame-plane.js | `$BRIDGE_SRC/frame-plane.js` | 新增 |
| server/assistbridge/src/input-wheel.js | `$BRIDGE_SRC/input-wheel.js` | 新增（2026-12-26 field fix）：滚轮归一化与 12 字节编码，`kvm.js`/`bridge.js`/`ai-fast-routes.js` 同轮必需 |
| server/assistbridge/src/open-failure.js | `$BRIDGE_SRC/open-failure.js` | 新增（2026-12-25 bridge-fix）：opening 失败原因分类纯函数 |
| server/assistbridge/src/session-queue.js | `$BRIDGE_SRC/session-queue.js` | 新增（2026-12-25 bridge-fix）：单会话等待提示/公平释放纯函数 |
| server/assistbridge/src/snapshot-composite.js | `$BRIDGE_SRC/snapshot-composite.js` | 新增（视频深优化候选）：快照按完整瓦片覆盖合成；需同时准备 `server/assistbridge/deps/` 锁定的 jpeg-js 依赖。部署前须按本次候选报告与现网三方比对，不得直接覆盖 |
| server/assistbridge/src/snapshot-worker.js | `$BRIDGE_SRC/snapshot-worker.js` | 新增（视频深优化候选）：Node worker_threads 中合成 JPEG，避免主事件循环阻塞键鼠；须与 snapshot-composite.js 和锁定依赖一同交付 |
| server/assistbridge/src/video-pacer.js | `$BRIDGE_SRC/video-pacer.js` | 新增（视频深优化候选）：仅依据持续本地写背压请求采帧节奏调整和恢复；不改质量、权限或键鼠准入，不声称宿主已应用速率 |

新文件模式 0644，属主跟同目录已有的 js 一样。覆盖的文件用备份做 `chmod --reference`。不要 chmod 777。

然后按上表和实际依赖闭包逐文件跑 `node --check`（视频深优化候选的桥入口闭包为 25 个 JS，另含 product-session 与 codec 依赖）。有一个失败就停，按本次已核验的完整回滚集合恢复，不要重启。

AI 接口新增依赖见 [3.0 视频控制部署补充](16-ai-control.md)。桥目录的 product-session 子目录中，server/product-session/lea-bridge-grant.cjs 须新增，channel-open.cjs 和 channel-choice.cjs 同步覆盖。扩展服务的 product-session 子目录也要包含同版授权模块。

### 3. 扩展服务

单元是 `qfremote-ext.service`。工作目录 `/opt/qfremote-ext`。启动是 `/usr/bin/node /opt/qfremote-ext/server.js`。

`server.js` 顶部硬加载，缺了会启动即崩。这四份必须在：

| 源 | 目标 | 动作 |
| --- | --- | --- |
| server/ext/server.js | `/opt/qfremote-ext/server.js` | 覆盖 |
| server/ext/product-session-path.js | `/opt/qfremote-ext/product-session-path.js` | 新增 |
| server/ext/points-core.js | `/opt/qfremote-ext/points-core.js` | 缺则新增，已有不覆盖 |
| server/ext/points-welfare-settlement.js | `/opt/qfremote-ext/points-welfare-settlement.js` | 缺则新增，已有不覆盖 |

`points-welfare-settlement.js` 再硬加载 `./points-core`。这两份自 `6251c2b` 起仓库没有改过。线上已经有的，不要用仓库这份盖掉。线上没有的，才新增。`page.js` 这一轮改过，要覆盖。

| 源 | 目标 | 动作 |
| --- | --- | --- |
| server/ext/page.js | `/opt/qfremote-ext/page.js` | 覆盖 |
| server/ext/license-core.js | `/opt/qfremote-ext/license-core.js` | 覆盖 |
| server/ext/license-pages.js | `/opt/qfremote-ext/license-pages.js` | 覆盖 |
| server/ext/orders-core.js | `/opt/qfremote-ext/orders-core.js` | 覆盖 |
| server/ext/home-page.js | `/opt/qfremote-ext/home-page.js` | 覆盖 |
| server/ext/account-selfservice-core.js | `/opt/qfremote-ext/account-selfservice-core.js` | 覆盖 |
| server/ext/account-selfservice-page.js | `/opt/qfremote-ext/account-selfservice-page.js` | 覆盖 |

`require('../product-session/...')` 从 `/opt/qfremote-ext/server.js` 会走到不存在的 `/opt/product-session`。现网模块在 `/opt/qfremote-ext/product-session/`。`product-session-path.js` 先找同目录下的 `product-session`，仓库布局才落到上一层。部署后解析结果必须落在 `/opt/qfremote-ext/product-session/`，落到 `/opt/product-session` 就是失败。

下面这组成套拷贝。漏一个，`gateway.cjs` 起不来（扩展会把它留空）。不要只拷 `api-key-desk.cjs`。不要拷任何 `*.test.cjs`。不要设置上面那六个编译期 `QFR_NATIVE_*`。三个 `QFR_NATIVE_*_FILE` 先只给演练进程，演练没过不要写进生产单元。

| 源 | 目标 | 动作 |
| --- | --- | --- |
| server/product-session/api-key-desk.cjs | `/opt/qfremote-ext/product-session/api-key-desk.cjs` | 覆盖。目录或文件不存在则新增 |
| server/product-session/gateway.cjs | `/opt/qfremote-ext/product-session/gateway.cjs` | 覆盖。目录或文件不存在则新增 |
| server/product-session/web-keepalive-policy.cjs | `/opt/qfremote-ext/product-session/web-keepalive-policy.cjs` | 覆盖。目录或文件不存在则新增 |
| server/product-session/host-control-consent.cjs | `/opt/qfremote-ext/product-session/host-control-consent.cjs` | 覆盖。目录或文件不存在则新增 |
| server/product-session/view-continuity.cjs | `/opt/qfremote-ext/product-session/view-continuity.cjs` | 覆盖。目录或文件不存在则新增 |
| server/product-session/authority-boundary.cjs | `/opt/qfremote-ext/product-session/authority-boundary.cjs` | 覆盖。目录或文件不存在则新增 |
| server/product-session/local-authority-wire.cjs | `/opt/qfremote-ext/product-session/local-authority-wire.cjs` | 覆盖。目录或文件不存在则新增 |
| server/product-session/signed-authority-ports.cjs | `/opt/qfremote-ext/product-session/signed-authority-ports.cjs` | 覆盖。目录或文件不存在则新增 |
| server/product-session/license-snapshot.cjs | `/opt/qfremote-ext/product-session/license-snapshot.cjs` | 覆盖。目录或文件不存在则新增 |
| server/product-session/session-admission.cjs | `/opt/qfremote-ext/product-session/session-admission.cjs` | 覆盖。目录或文件不存在则新增 |
| server/product-session/ai-guide.cjs | `/opt/qfremote-ext/product-session/ai-guide.cjs` | 新增 |
| server/product-session/fast-lane-gate.js | `/opt/qfremote-ext/product-session/fast-lane-gate.js` | 新增 |
| server/product-session/channel-choice.cjs | `/opt/qfremote-ext/product-session/channel-choice.cjs` | 新增（2026-12-26 双通道裁决）；`ai-fast-routes.js` 运行时硬依赖 |
| server/product-session/channel-open.cjs | `/opt/qfremote-ext/product-session/channel-open.cjs` | 新增（2026-12-26 双通道 HTTP 结果）；`ai-fast-routes.js` 运行时硬依赖 |

`ai-guide.cjs` 在同目录 `require('./fast-lane-gate.js')`。`loadProductSession` 的仅接受受限的 `.cjs` 文件名和明确列出的 `fast-lane-gate.js`。两份 `fast-lane-gate.js`（桥目录和产品会话目录）必须是同一份字节。漏了 `.js`，扩展服务发指南或权益票时会崩。

`gateway.cjs` 直接要 `view-continuity.cjs`、`web-keepalive-policy.cjs`、`authority-boundary.cjs`。保活策略再要 `host-control-consent.cjs`，同意再要 `local-authority-wire.cjs`，线格式再要 `signed-authority-ports.cjs`，端口再要 `license-snapshot.cjs`。`authority-boundary.cjs` 也要 `license-snapshot.cjs`。`api-key-desk.cjs` 没有本地 require，但和这一套一起放。`session-admission.cjs` 不是网关启动时加载的，这一轮改过，仍然放进同一目录。

扩展服务旁边如果已经有 `native-gateway.cjs`、`native-prod-assembly.cjs`、`native-authority-assembly.cjs`，保留这三件。不要用仓库里的旧副本覆盖，回滚时也不要删。六个编译期变量仍然不设。三个 `QFR_NATIVE_*_FILE` 没配齐时，native 入口保持 503。

上一轮清单漏了 `registration-ip.cjs`。`server/ext/license-core.js` 第 22 行是 `require('../registration-ip.cjs')`。文件在 `/opt/qfremote-ext/license-core.js` 时，Node 找的是 `/opt/registration-ip.cjs`，不是 `/opt/qfremote-ext/registration-ip.cjs`。放到扩展目录旁边等于没补上。注册服务同一行 require，这一轮不覆盖注册、不重启 `qfremote-register.service`。正在跑的注册进程不会因为旁边多了一个文件就换代码。

上一轮补件之后日志是 `native-login-assembly-unavailable`。三个 `QFR_NATIVE_*_FILE` 只要设了其中一个，装配抛错就打这行，并且登录入口保持 503。`leaCore` 没起来时抛的是 `LEA binding ledger unavailable`。`relay-core.js` 是另一段：失败打 `l5-modules-load-failed`，不一定挡住上面那行 ready。演练要两段都过，不能只看见 ready。

| 源 | 目标 | 动作 |
| --- | --- | --- |
| server/registration-ip.cjs | `/opt/registration-ip.cjs` | 新增。不要改成扩展目录下的同名文件 |
| server/ext/qf-diagnostics.js | `/opt/qfremote-ext/qf-diagnostics.js` | 缺则新增，已有则备份后覆盖 |
| server/ext/lea/forbidden-keys.js | `/opt/qfremote-ext/lea/forbidden-keys.js` | 缺则新增，已有则备份后覆盖 |
| server/ext/lea/lea-core.js | `/opt/qfremote-ext/lea/lea-core.js` | 缺则新增，已有则备份后覆盖 |
| server/ext/lea/lea-channel.js | `/opt/qfremote-ext/lea/lea-channel.js` | 缺则新增，已有则备份后覆盖 |
| server/ext/lea/lea-routes.js | `/opt/qfremote-ext/lea/lea-routes.js` | 缺则新增，已有则备份后覆盖 |
| server/ext/lea/mfa-core.js | `/opt/qfremote-ext/lea/mfa-core.js` | 缺则新增，已有则备份后覆盖 |
| server/ext/relay-core.js | `/opt/qfremote-ext/relay-core.js` | 缺则新增，已有则备份后覆盖 |
| server/ext/idr-core.js | `/opt/qfremote-ext/idr-core.js` | 缺则新增，已有则备份后覆盖 |
| server/ext/quality-core.js | `/opt/qfremote-ext/quality-core.js` | 缺则新增，已有则备份后覆盖 |
| server/ext/transfer-core.js | `/opt/qfremote-ext/transfer-core.js` | 缺则新增，已有则备份后覆盖 |
| server/ext/recording-core.js | `/opt/qfremote-ext/recording-core.js` | 缺则新增，已有则备份后覆盖 |

`lea-core.js` 要 `../qf-diagnostics`，`qf-diagnostics.js` 要 `./lea/forbidden-keys`。`lea-routes.js` 要 `./lea-channel`。`mfa-core.js` 没有项目内 require，仍然要在。五份 L5 一起缺一就打 `l5-modules-load-failed`。不要拷 `lea/test/`。

native 登录这条链的依赖在产品会话目录。三件已有文件继续保留。下面这些不是那三件；线上没有就新增，已有就备份后覆盖。不要拷 `*.test.cjs`。

| 源 | 目标 | 动作 |
| --- | --- | --- |
| server/product-session/native-login-issuer.cjs | `/opt/qfremote-ext/product-session/native-login-issuer.cjs` | 缺则新增，已有则备份后覆盖 |
| server/product-session/native-wire.cjs | `/opt/qfremote-ext/product-session/native-wire.cjs` | 缺则新增，已有则备份后覆盖 |
| server/product-session/local-authority.cjs | `/opt/qfremote-ext/product-session/local-authority.cjs` | 缺则新增，已有则备份后覆盖 |
| server/product-session/local-authority-store.cjs | `/opt/qfremote-ext/product-session/local-authority-store.cjs` | 缺则新增，已有则备份后覆盖 |
| server/product-session/native-replay-guard.cjs | `/opt/qfremote-ext/product-session/native-replay-guard.cjs` | 缺则新增，已有则备份后覆盖 |
| server/product-session/readonly-worker.cjs | `/opt/qfremote-ext/product-session/readonly-worker.cjs` | 缺则新增，已有则备份后覆盖 |
| server/product-session/native-gateway.cjs | `/opt/qfremote-ext/product-session/native-gateway.cjs` | 线上已有则保留。没有才新增，不要用仓库旧副本覆盖 |
| server/product-session/native-prod-assembly.cjs | `/opt/qfremote-ext/product-session/native-prod-assembly.cjs` | 线上已有则保留。没有才新增，不要用仓库旧副本覆盖 |
| server/product-session/native-authority-assembly.cjs | `/opt/qfremote-ext/product-session/native-authority-assembly.cjs` | 线上已有则保留。没有才新增，不要用仓库旧副本覆盖 |

`native-prod-assembly.cjs` 要 `native-login-issuer.cjs`。issuer 要 `native-wire.cjs` 和 `local-authority-wire.cjs`。`native-authority-assembly.cjs` 要 `local-authority.cjs`、`native-replay-guard.cjs`。`local-authority.cjs` 要 `local-authority-store.cjs` 和 `license-snapshot.cjs`。`native-gateway.cjs` 另要 `readonly-worker.cjs`。加载失败打 `native-gateway-unavailable`，native 网关入口保持 503。

#### staging 演练

在将要启动的那套文件的副本上做，不要对正在听端口的生产扩展进程做。生产扩展现在仍是回滚后的那一版，演练没过就不要重启它。密钥在演练机器上现生成，模式 0600，不要打印，不要写进 git。六个编译期变量不要出现在环境里。

演练通过必须同时满足：标准输出有 `"ev":"native-login-assembly-ready"`，有 `"ev":"l5-modules-loaded"`，没有 `native-login-assembly-unavailable`，没有 `lea-unavailable`，没有 `l5-modules-load-failed`，没有 `native-gateway-unavailable`。只看到 ready、旁边却是 `l5-modules-load-failed`，不算过。缺 `registration-ip.cjs`、缺 `lea-core.js`、缺 `native-login-issuer.cjs` 或 `local-authority.cjs` 时不得出现 ready。

仓库里的负测是 `node --test server/ext/test-native-login-drill.cjs`。对着演练副本时，把副本摆成和仓库一样的相对路径（`registration-ip.cjs` 在扩展目录的上一层），然后：

```
umask 077
export DRILL_ROOT=$(mktemp -d)
QF_DRILL_SERVER=/绝对路径/演练副本/qfremote-ext/server.js \
  node -e 'const {runLauncher}=require("./server/ext/native-login-drill.cjs"); const out=runLauncher(process.env.DRILL_ROOT,[]); console.log(JSON.stringify(out.verdict)); if(!out.verdict.ok) process.exit(1);'
rm -rf "$DRILL_ROOT"
```

`verdict.ok` 不是 true 就停。不要把 stdout 里的指纹以外的材料贴进工单。不要重启生产扩展。

#### 宿主回执

MeshCentral 自带的 agent 不会发 `qfHostReceipt`。桥只听两处：桌面通道二进制 cmd 17，以及文本帧 `{"type":"console","msg":"<严格 JSON>"}`。请求体 `{ok:true}`、传输层 `SENT_ACCEPTED` 都不是回执。`/ai/op` 和 `/fast/input` 只有宿主真的送出 `status:"executed"` 且 `host:true`、`accepted:true`、`opId` 对得上才成功。

| 源 | 目标 | 动作 |
| --- | --- | --- |
| server/assistbridge/host/qf-host-receipt.js | 被控电脑上 MeshAgent 确认会加载的模块目录 | 新增。不要放进 `$BRIDGE_SRC`，不要放进 `/opt/qfremote-ext` |

确认不了那个目录就停。模块的 `tryInstall` 若 `hooked` 为 false，就还没有接到桌面帧，不要当成已经会发回执。`injectInput` 只有在操作系统接受了这次输入时才能返回 `{executed:true}`。没有注入函数、注入抛错、或只返回 `SENT_ACCEPTED` / `{ok:true}` 时，模块发出的是 `rejected`，不是 `executed`。被控端还没加载这份文件之前，东京的 `/ai/op` 和 `/fast/input` 不得记成已执行。

桥这一轮只为这件事多覆盖 `bridge.js` 和 `kvm.js`。发出 `qfHostOp` 只是向宿主提问，提问本身不是回执。普通快照不等 200 毫秒。快速通道仍只 Pro，没消息则 `timeout`。只换这两份的命令、宿主安装命令和普通与 Pro 的分验在 [docs/qf30-bot/15-receipt-delta.md](15-receipt-delta.md)。不要按上面整张表重拷，也不要为了这一轮重启 `qfremote-ext.service`。

#### Pro 票

`POST /license/api/self-api-key/entitlement` 的代码已经在 `server.js`。它只在扩展服务按本清单重启之后才在线上。签发要 `ai-guide.cjs` 和两份字节相同的 `fast-lane-gate.js`，以及同一个 `QFR_ENTITLEMENT_SECRET` 同时在扩展进程和已经保留的桥进程里。普通快照不读这个秘密。验的时候分开：没有票、过期、只有 `proActive` 不得进快速通道；有效 Pro 才 `fast: true`。`transport=snapshot` 仍是 `SNAPSHOT_NOT_VIDEO`。

对上面每一个覆盖或新增的 js 和 cjs 跑 `node --check`。失败就停，不要重启。

### 4. 官网只改永久套餐那一句

不要整页覆盖 `website/official/index.html`。不要整页覆盖 `website/official/pricing/index.html`，也不要覆盖 `website/official/help/index.html`。分支上的 index 和 pricing 比现网旧，整页覆盖会把现网打回旧版。

只看现网正在对外的那一页。第四格如果已经是「已下架」而且没有新购链接，就不要改。如果还是购买按钮，或者还写着「终生免费更新」，只改这一格：标题改成已下架，去掉新购链接，句子用「已持有的旧永久密钥仍然有效。¥18 不是新的永久档。不能新购。」1 天 ¥2、7 天 ¥6、30 天 ¥9.9 不动。找不到这一格就停，不要重写整页。

改一句不要 `nginx -s reload`。不要覆盖 help、privacy 或 `server/webapp`。`server/webapp/app-5018ec7b.js` 仍写着永久套餐，不要碰。

官网价格页只加对比表里的一行「远控通道」。普通列仍是原来的快照速度和功能，窄条不能当成全屏。Pro 列才有持续画面订阅、独立输入、快速 batch 和会话复用；服务端核验当前权益，到期或撤销后立刻回到快照；请求头、本地标记和旧令牌打不开；只能收快照时不是原生视频。仓库里的 `website/official/pricing/index.html` 只插了这一行。现网如果还没有，只插入这一行，不要整页覆盖。已经有了就不要再改别的格子。不要改 `website/official/index.html`，不要改 help。

三端同一句已经在仓库的 `server/webapp/index.html`、`windows/about.html`、`android-app/lib/ui/me_page.dart`。这一轮东京重启不发布 Windows、不上架 Android，也不要为了这句话去覆盖 `server/webapp/app-5018ec7b.js`。

### 5. 先迁三把，再重启

这一步仍用仓库检出里的脚本，对着第 0 步找到的令牌文件。不要在桥已经换成新代码并重启之后才迁。

```
node server/assistbridge/src/migrate-three.js --list --file "$TOKEN_FILE"
```

`count` 必须等于第 1 步打出来的那一个数。从输出里自己挑 3 个 `role` 为 `assistant` 且 `bound` 为 false 的 id。挑不够 3 个就停。不要挑 view，不要挑 owner。不要把这份输出提交进 git。

nodeId 用第 0 步从现网白名单和这台设备读到的那一个，整段相等。不要从仓库 `config.js` 的默认值抄。`$TOKEN_COUNT` 就是第 1 步打印的 `count`，原样抄，不要心算，也不要改成 171 或 174。

```
node server/assistbridge/src/migrate-three.js \
  --file "$TOKEN_FILE" \
  --node "$NODE_ID" \
  --ttl-ms 604800000 \
  --expect-count "$TOKEN_COUNT" \
  --id "$ID1" --id "$ID2" --id "$ID3"
```

成功时标准输出只有一行 JSON：`ok`、`code` 为 `migrated`、`ids`、`expiresAt`、`nodeId`。没有明文。退出码不是 0 就是失败。

失败时：用 `.bak-旧SHA` 把令牌文件覆盖回去，再跑一次第 1 步的条数命令，确认条数回到备份、`bound 0`。不要重启桥。已经拷上的 js 也用备份盖回去。扩展服务也不要重启。

成功时再确认读回，仍然不要打印记录正文：

```
node -e 'const fs=require("fs"); const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const rs=Array.isArray(d.tokens)?d.tokens:(Array.isArray(d.records)?d.records:[]); const ids=new Set(process.argv.slice(2)); const hit=rs.filter(r=>ids.has(r.id)); console.log("envelope", Array.isArray(d.tokens)?"tokens":"records", "count", rs.length, "hit", hit.length, "hitBound", hit.filter(r=>r.boundNodeId).length, "hitExpiry", hit.filter(r=>Number.isFinite(r.expiresAt)).length, "otherBound", rs.filter(r=>!ids.has(r.id)&&r.boundNodeId).length);' "$TOKEN_FILE" "$ID1" "$ID2" "$ID3"
```

必须是 `count` 等于 `$TOKEN_COUNT`、`hit 3`、`hitBound 3`、`hitExpiry 3`、`otherBound 0`，信封仍是 `tokens`。不是就按失败处理，不要重启。输出里不得出现明文或 `plaintextHash`。

### 6. 重启

只在第 5 步读回成功、并且上一节 staging 演练 `verdict.ok` 为 true 之后做。演练没过就不要做下面第 1 步。扩展服务现在仍是回滚后的那一版。

1. `sudo systemctl restart qfremote-ext.service`
2. 只重启第 0 步确认过的生产桥进程，以及父线已经确认会拉起它的那个看门狗。启动方式必须和这个进程原来的启动方式一样，工作目录和脚本路径不变。不知道原来怎么拉起的，就停，不要新起一份，也不要重启 staging。
3. 不要重启 `qfremote-register.service`，不要重启登录垫片，不要重启好友服务。
4. 不设 `QFEXT_ACCOUNT_DELETE_EXECUTE=1`。
5. 没有改现网那一句永久文案、也没有插入「远控通道」这一行，就不要 `nginx -s reload`。只插了一行时也不要整页覆盖，reload 只在这一行已经写进现网文件之后。
6. `QFR_ENTITLEMENT_SECRET` 由父线在这台机器上现生成，同时注入扩展服务和桥。不要写进仓库，不要写进命令历史，不要写进会进 git 的配置。长度至少 16。没设、太短、或只注入了一边，Pro 的 `/fast/open` 是 503 `ENTITLEMENT_UNAVAILABLE`，普通快照不读这个秘密、不受影响。做法：

```
umask 077
openssl rand -hex 32 > /root/qfr-entitlement-secret
install -d -m 0755 /etc/systemd/system/qfremote-ext.service.d
# 用编辑器把下面两行写进 drop-in，值从 /root/qfr-entitlement-secret 读，不要 echo 到终端：
# [Service]
# Environment=QFR_ENTITLEMENT_SECRET=<文件里的那一行>
```

桥没有现成单元就不要新造一个。把同一行写进已经在拉起生产桥的那个环境文件或已有 drop-in，权限 600。读不出来原来怎么注入环境，就停。写完 `shred -u /root/qfr-entitlement-secret`。然后 `systemctl daemon-reload`。这一步还不重启，重启仍在上面的 1 和 2。细节在 `docs/qf30-bot/14-fast-lane.md`。

### 7. 部署后验

1. `systemctl is-active qfremote-ext.service` 是 active，日志里没有启动即退出。注册、登录垫片、好友的 pid 与重启前相同。
2. 在服务器上确认九个模块都从扩展目录解析，而不是 `/opt/product-session`：

```
node -e 'const {resolveProductSessionFile,usesExtProductSession}=require("/opt/qfremote-ext/product-session-path"); const from="/opt/qfremote-ext/server.js"; const names=["api-key-desk.cjs","gateway.cjs","web-keepalive-policy.cjs","host-control-consent.cjs","view-continuity.cjs","authority-boundary.cjs","local-authority-wire.cjs","signed-authority-ports.cjs","license-snapshot.cjs"]; for (const n of names) { const p=resolveProductSessionFile(n, from); if (!usesExtProductSession(p, from) || p.startsWith("/opt/product-session")) { console.log("FAIL", n, p); process.exit(1);} console.log("ok", n);} '
```

3. 未登录调用三条 API，期望 401，响应里没有秘密。
4. 用测试账号做四条负例，不要用真实用户的设备码：别人的设备、未绑定、已封禁、设备哈希和令牌对不上。四条都不得返回 `secret`。一条对得上的才返回一次秘密。说明书里有账号和设备哈希，没有秘密，没有设备码明文。撤销后再下载说明书期望 404。`self-api-keys.json` 里搜不到秘密和设备码明文。
5. 三把迁过的令牌能在这台 nodeId 上开会话。换一台是 403 `token-device-mismatch`。任意另一把未绑定的 assistant 是 403 `token-unbound`。秘密从父线原有的、权限 600 的文件里读进进程，不要放进命令行。用完若做了临时副本，`shred -u` 掉。
6. `GET /session/:id/clipboard` 的 JSON 有 `bodyIncluded: false`，没有 `text` 字段，响应里没有剪贴板正文。
7. 不给 ACK 的 open 在 `ackTimeoutMs`（默认 75000）内返回 503 `notify-ack-required`，会话被清掉，不得一直挂着。补一次轻量 ACK 不占用 agent 次数，之后的 open 不再被 ACK 堵住。
8. `QFEXT_ACCOUNT_DELETE_EXECUTE` 不是 `1`。不要为了验证去打开它。
9. 测试账号新下永久单失败，码是 `plan-retired` 或 `PLAN_RETIRED`。该账号已有的按天密钥不得变成 `revoked`，事由不得是 `upgrade-permanent`。
10. 现网价格页若改过那一格，第四格是已下架，没有新购链接。应用内旧购买卡可以仍显示永久，不要说成已经改掉。

### 8. 回滚

1. 用 `.bak-旧SHA` 把这一轮覆盖过的 `bridge.js`、`kvm.js`、扩展服务改过的文件、产品会话目录、令牌文件盖回去。没有备份的新文件（只在这一轮出现的）删掉，不要留着被旧进程意外加载。`/opt/registration-ip.cjs` 若是这一轮才新增的，删掉；原来就有的用备份盖回去。不要重启注册。`native-gateway.cjs`、`native-prod-assembly.cjs`、`native-authority-assembly.cjs` 不在这份删除名单里，回滚时保留，不要用仓库副本覆盖。被控端的 `qf-host-receipt.js` 若已放上，拿掉之后回执回到未证实，不要改记成已执行。官网若只改了一句或只插了「远控通道」一行，把那一处改回备份里的原文。没改过官网就不要动页面。
2. 只重启这一轮真正重启过的单元和生产桥进程。没重启过的不要碰。不要重启 staging，不要重启注册，不要重启登录垫片，不要重启好友服务。
3. 不要删除 `account-selfservice.json`，不要改已经写出的 `executeAfter`。回滚后确认仍不设 `QFEXT_ACCOUNT_DELETE_EXECUTE=1`。
4. 令牌文件用备份覆盖。不要在回滚时打印令牌明文，不要 `cat` 令牌文件。盖完后只打条数和信封，应回到备份时的 `count`，信封仍是 `tokens`。不要拿 171 或 174 当必须相等的目标。
5. `/opt/qfremote-license/state.json` 若这一轮没有新的永久发钥，就不要用账本备份覆盖。若误发过，先停扩展服务，再把账本备份盖回去，然后启动。不要手改账本。
6. `self-api-keys.json` 只含哈希。回滚代码后可以留着，也可以改名为 `.held`。不要把它拷进仓库。
7. 回滚后再看扩展服务是 active，未登录 API 仍是 401，删除执行器仍不是 `1`。

## Windows

`tools/win-package-check/b2-companions-sha256.json` 仍是占位。SHA 记 `PENDING_PARENT_B2`。未签名包不是 3.0 阻塞项，也不是通过。父线录到真实校验和之前保持这样。
