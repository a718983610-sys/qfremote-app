# 外部 AI 快速通道（父线清单）

这一轮叠在 `docs/qf30-bot/12-bridge-finish.md` 上。不新开基线，不动 main，不合并，不签名，不上架。不改 `server/friends/friends.html`。不把真实邮箱、密钥、令牌、密码写进仓库。正式远控 0/8。本文没有部署，也没有上架。

父线先按 12 做备份、三把 assistant 迁移、只重启 `qfremote-ext.service` 和已经确认的桥进程。不要重启 `qfremote-register.service`，不要重启登录垫片，不要重启好友服务。不设 `QFEXT_ACCOUNT_DELETE_EXECUTE=1`。不要整页覆盖 `website/official/index.html`。

## 权益

普通会员和有效 Pro 共用这些修复，不是 Pro 专属，也没有故意把普通路径放慢：

- 窄条不能冒充全屏。1920×32、1024×64 在已有屏幕尺寸时不写入 `fullFrame`，快照立刻 409 `strip-not-full`，`waited: false`，没有 jpeg 正文，不进 12 秒刷新。
- 没有 SOF 的旧假 JPEG 仍走原来的全帧路径。屏幕尺寸还是 0 时也不把瓦片判成窄条。
- 旧帧不能冒充新帧。画面平面遇到更小的 `sourceSeq` 返回 `STALE_SEQ`，不替换最新完整帧。
- 坐标只在请求带了 `space` 或 `display` 时才映射。旧客户端仍按像素发，行为不变。AI 操作带了 x、y 就映射。越界是 `pointer-outside`。
- 没有真实宿主回执不算成功。请求体里的 `{ok:true}`、`{host:true}`、传输层 `SENT_ACCEPTED` / `SENT_UNCONFIRMED` 都不是回执。现网桥有 `hostReceiptFor` 和 `fastSendInput`，不是只在测试里注入。成功只有宿主通道送来的严格 JSON：`qfHostReceipt: true`、`opId` 对得上这一步真正发出的操作、`status` 为 `executed`、`host === true`、`accepted === true`。cmd 17 的正文按这个对象解析。对不上是 `RECEIPT_NOT_HOST`。
- batch 每一步的 `receiptStatus` 只可能是 `executed`、`rejected`、`timeout`、`takeover`、`interrupted`。输入门拒绝是 `rejected`，不是成功。快速通道等宿主消息，期限默认 200 毫秒，到点没有消息是 `timeout`，这个定时器不 `unref`。普通 `/ai/op` 不等这个期限：门拒绝立刻 `rejected`，发出去但仍没有宿主消息就是 `RECEIPT_NOT_HOST`，不睡普通快照。
- 断线把还在等的回执收成 `interrupted` 并松开按键。用户走原来的键鼠队列会 `takeover`。Pro 到期或撤销也松开还按着的键，不重放已经过期的动作。
- MeshCentral 自带 agent 不会发出 `qfHostReceipt`。发送端是被控电脑上的 `server/assistbridge/host/qf-host-receipt.js`，而且只有 `injectInput` 返回 `executed: true` 才发 `executed`。cmd 17 和 `{"type":"console","msg":...}` 才是桥认的宿主通道。这份文件还没加载到那台电脑上之前，`/ai/op` 和 `/fast/input` 不会报成功。不要把画面变化、传输接受或桥发出的 `qfHostOp` 提问写成已经执行。
- 普通快照限速仍是每秒 2 次。鼠标变更等待没有改。这两段没有量，不要写成提速。

Pro 才有的是：持续画面订阅、独立输入、快速 batch、会话复用。服务端用扩展服务签发的 HMAC 票判断，不看 `proActive: true`、请求头、本地标记或旧令牌。票的 `source` 必须是 `license`。永久 Pro 要 `permanent === true`（账本里是 `permanentPro.status === 'active'`）。限期 Pro 要 `proUntil > now`。`revoked` 优先拒绝。

票的默认寿命 120 秒。桥上没有第二条到扩展服务的实时查询。撤销之后，下一张按当前账本签发的票会立刻拆掉快速通道；已经发出、尚未过期的旧票，最迟在它自己的 `exp` 失效。不要把这 120 秒写成已经是零延迟撤销。

外部 AI 如果只能收快照，即使 Pro，打开时 `transport=snapshot`。响应 `video: false`，`code: SNAPSHOT_NOT_VIDEO`。这不是原生实时视频。画面对象上的 `video` 也恒为 false，因为没有视频编码。

普通指南不写 `/fast/open`、`/fast/input`、`/fast/batch`。Pro 指南才写这些路由，并写明兼容模式。

## 本地实测（不是真机，不是提速声明）

同一进程里跑了 31 次完整帧和回执、11 次 8 步 batch、31 次重连。失败都是 0。单位是毫秒。这是内存里的拷贝和函数调用，不是东京往返，不是真机画面变化。

| 段 | 中位 | P95 | n | 失败 |
| --- | --- | --- | --- | --- |
| 最新完整帧（本地平面） | 0.036 | 0.088 | 31 | 0 |
| 宿主回执（注入的函数） | 0.010 | 0.081 | 31 | 0 |
| 8 步 batch | 0.074 | 0.143 | 11 | 0 |
| 重连（不握手、不重放） | 0.000 | 0.007 | 31 | 0 |

原样 JSON（单独跑 `frame-plane.test.cjs` 的那一次）：

```json
{"latestCompleteMs":{"median":0.03561300000001211,"p95":0.08764399999999739,"n":31,"fail":0},"receiptMs":{"median":0.009555000000005975,"p95":0.08101299999999867,"n":31,"fail":0},"batch8Ms":{"median":0.07448599999999317,"p95":0.14270799999999895,"n":11,"fail":0},"recoverMs":{"median":0.0004199999999912052,"p95":0.00742599999999527,"n":31,"fail":0}}
```

没有量、也不要写成变快的：12 秒刷新验证、鼠标 800 毫秒变更等待、普通快照 500 毫秒间隔、东京 RTT、真机首帧、真机操作后的画面变化。窄条改为立即拒绝是正确性修复，`waited: false`，不是把 12000 毫秒写成已经测过的提速。上一轮五段计时仍以 12 号文档为准，这里没有重测。上面的「宿主回执」一行仍是注入了 `status: executed` 的函数，不是真机，也不是那 200 毫秒期限。真机上没有宿主消息时，快速通道会把这一步记成 `timeout`，这是等待，不是提速。普通快照不走这个等待。

## 父线多拷的文件

12 号文档的桥列表现在是 19 个。这一轮新的四个是新增：`ai-fast-routes.js`、`fast-lane-gate.js`、`fast-session.js`、`frame-plane.js`。`ack-budget.js` 和 `migrate-three.js` 仍然不要拷进 `$BRIDGE_SRC`。

产品会话目录再覆盖 `api-key-desk.cjs`，并新增 `ai-guide.cjs` 和 `fast-lane-gate.js`。扩展服务覆盖 `server.js`。`fast-lane-gate.js` 不要交给 `loadProductSession`，它只接受 `.cjs`。

`QFR_ENTITLEMENT_SECRET` 由父线在部署那台机器上现生成，长度至少 16。同一个值注入两边：`qfremote-ext.service` 的 drop-in，以及已经在拉起生产桥的那个环境。不要写进 git，不要出现在命令历史里。桥也可以读 `bridge.cfg.entitlementSecret`，同样不要写进仓库。没设、短于 16、或只注入了一边时，`/fast/open` 是 503 `ENTITLEMENT_UNAVAILABLE`，`fallback` 为 `snapshot`。普通快照不读这个秘密。

生产桥和 staging 桥按 12 号文档第 0 步分开。条数只认生产令牌文件的 `tokens` 或 `records` 数组，不认 171，也不认冻结的 174。扩展回滚保留现网的 `native-gateway.cjs`、`native-prod-assembly.cjs`、`native-authority-assembly.cjs`，不覆盖、不删除，也不要设置六个 `QFR_NATIVE_*`。官网只在价格页对比表加「远控通道」一行，不要整页覆盖 `website/official/index.html`。三端文案在仓库里，这一轮不发布客户端。

拷贝和 `node --check` 的顺序、失败就停、回滚用 `.bak-旧SHA`，都跟 12 号文档一样。不要新写一个 systemd 单元。

## 部署后验

1. 窄条快照：屏幕尺寸已知、只有 1920×32 或 1024×64 时，`GET /session/:id/snapshot` 是 409 `strip-not-full`，JSON，没有 jpeg，`waited` 为 false。不要为了验证去睡 12 秒。
2. 普通账号，或过期、被撤销、只有 `proActive` 的账号：`POST /session/:id/fast/open` 不带有效票是 403 `FAST_LANE_PRO_REQUIRED`，`fallback` 为 `snapshot`。改 `x-pro`、在正文里写 `proActive: true`、拿旧字符串当票，都不能打开。
3. 有效 Pro：扩展服务 `POST /license/api/self-api-key/entitlement` 核验 API 秘密后返回票。响应里可以有票，不能回显 API 秘密。桥 `POST /session/:id/fast/open` 带 `x-qfr-entitlement` 返回 `fast: true`。`transport=snapshot` 时 `video` 为 false，码是 `SNAPSHOT_NOT_VIDEO`。
4. 票换成过期或撤销后的权益再请求，快速通道关掉，`releasedKeys` 带上还按着的键。之后普通 `POST /session/:id/ai/op` 仍可用，响应 `fast: false`。
5. `ai/op` 和 `/fast/input` 没有宿主 `executed` 回执时不得 200。普通路径不睡 200 毫秒。快速路径没有消息时，这一步是 `timeout`，不是成功。`SENT_ACCEPTED` 和 `SENT_UNCONFIRMED` 仍只表示传输接受了。旧的键鼠路由可以返回 `ok: true` 加 `SENT_UNCONFIRMED`，那不是效果已证实。被控端的 `qf-host-receipt.js` 还没在操作系统接受输入之后送出 `qfHostReceipt` 之前，不要把操作记成已执行。
6. 指南正文没有 API 秘密，也没有权益秘密。普通指南搜不到 `/fast/open`。
7. 剪贴板、ACK、三把迁移的行为和 12 号文档不变。`QFEXT_ACCOUNT_DELETE_EXECUTE` 不是 `1`。

## 真机（只列清单，本文件没有真机结果）

分步期望码在 [docs/qf30-bot/15-receipt-delta.md](15-receipt-delta.md)。这里仍然没有真机结果，正式仍是 0/8。

普通账号和有效 Pro 分开做。正式仍是 0/8。

- 普通账号不能打开快速通道。快照仍是原来的速度和功能，窄条不再被当成全屏。没有回退。
- 有效 Pro 能订阅完整帧。batch 只有宿主回执是 `executed` 才算成功；拒绝、超时、接管、中断要能分开。只能收快照的环境被标成兼容模式，不叫实时视频。
- 被控端还没加载 `qf-host-receipt.js`，或 `injectInput` 还没返回 `executed: true` 时，这一条保持未证实。不要写成已经执行成功。
- Pro 到期或撤销后，按键松开，快照控制还在。恢复 Pro 后可以再开快速通道。
- 断线不留下按住的键，过期动作不重放。

## 回滚

按 12 号文档把 19 个桥文件和扩展服务盖回去。这一轮新出现、线上原来没有的 `ai-fast-routes.js`、`fast-lane-gate.js`、`fast-session.js`、`frame-plane.js`、`ai-guide.cjs`、产品会话目录里的 `fast-lane-gate.js`，回滚时删掉。不要留着被旧进程加载。`native-gateway.cjs`、`native-prod-assembly.cjs`、`native-authority-assembly.cjs` 不要删，也不要换回仓库里的旧副本。权益秘密的 drop-in 可以留着，不进仓库。不要重启注册、登录垫片、好友。
