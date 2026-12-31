# QFRemote 3.0 个人 API

密钥必须同说明书一起交付给受信任的 AI。把密钥放进它的密钥管理器，单独导入说明书。不要发账户密码或登录 Cookie。用 Node.js 18.17 及以上版本，推荐 Node 24。SDK 无运行时依赖。

## 第一次使用

1. 电脑登录并显示在线后，在同账号的 API 设置页选中这台设备。有多个已付订单时选一笔。生成密钥并下载专属说明书。页面退出后不再显示密钥明文。
2. 从说明书填写环境变量 `QFR_KEY_ID`、`QFR_DEVICE_ID`、`QFR_ACCOUNT_ID`，由密钥管理器注入 `QFR_API_KEY`。官方站点之外的部署还要填写可信的 `QFR_BASE_URL`。SDK 只接受 HTTPS，回环地址可用 HTTP 测试。不会跟随重定向。
3. 运行 `node examples/list-keys.js`。这个保留旧文件名的示例只读本钥资料。核实账号、设备、期限和剩余额度。运行 `node examples/observe.js` 收一帧后关闭，快照可能扣一次额度。

## 复用连接

```js
const {createClient} = require('./sdk')
const client = createClient({
  baseUrl: process.env.QFR_BASE_URL || 'https://app.qfremote.top',
  apiKey: process.env.QFR_API_KEY,
  keyId: process.env.QFR_KEY_ID,
  accountId: process.env.QFR_ACCOUNT_ID,
  deviceId: process.env.QFR_DEVICE_ID,
  onState: ({state, code}) => console.log(state, code || '')
})
async function readScreen() {
  try {
    const {status, json} = await client.openControl({channel: 'auto'})
    if (status !== 200) throw Error(json.code)
    if (json.channel === 'video') {
      for await (const frame of client.frames()) {
        console.log(frame.seq, frame.width, frame.height)
        break
      }
    } else {
      const shot = await client.frame()
      if (shot.json?.frame?.current) console.log(shot.json.frame.seq)
    }
  } finally {
    await client.close()
  }
}
readScreen().catch(e => console.error(e.code || e.message))
```

实际连续控制时保留一个 client 和一个订阅。等用户决定断开后再调用 close。握手、保活和画面允许恢复，同一操作的键鼠、批次、付费快照不会自动重放。应用必须让 Node 进程保持运行。

会话自然到期后，刚好在换号期间调用的 `input()` 或 `frame()` 会等待原设备重新连上，默认上限 1500 毫秒。可在 `createClient` 设置 `resumeWaitMs`，填 0 取消等待。首次连接前仍需先调用 `openControl()`。收到 `QFR_RESUME_PENDING` 且 `dispatched === false` 表示本次操作未发出，后台继续恢复。主动关闭或换钥会取消等待。过期的旧连接若已被桥接端明确拒绝，返回 `dispatched: false` 并退回本次预留额度。收到其他错误时不能推断操作未执行。

若恰好是这次键鼠请求先发现旧连接自然结束，SDK 只在收到 HTTP 409、业务码为 `QFR_CONTROL_GONE` 或 `QFR_CONTROL_RECONNECT` 且 `dispatched === false` 时，才会在同一个等待预算内把未发出的动作交给原设备的新连接一次。沿用原 opId。用户停止、换钥、网络超时、HTTP 202、宿主回执丢失均不会触发这条路径。短暂的授权发布中断可返回 HTTP 503 和 `ENTITLEMENT_UNAVAILABLE`，标明未发出的动作会退回预留额度，SDK 不会自动补发。

| 需要 | 接口 |
| --- | --- |
| 核实身份和设置 | `client.connect()` 读取本钥资料。与预期不符时停止 |
| 普通命令 | `client.execute('sys.ping')`，202 后使用 `client.waitForJob(r.json.job_id)`。整个默认异步路径也只发一次 |
| 批量和取消 | `client.batch(steps)`、`client.job(id)`、`client.cancelJob(id)`。取消无法撤回已发送的操作 |
| 键鼠 | `client.input({kind:'move', x:12, y:20})`。每步使用唯一 opId。202 仅代表已发送或待确认 |
| 支持编号回执的宿主 | `client.receipt(opId)`。hostReceipt 为 true 表示宿主确认。要判定界面变化仍需核对画面 |
| 无编号回执的宿主 | hostAck 为 false。操作结果不明时核对画面，禁止自动补发 |
| 连续画面 | `client.frames()` 仅返回当前完整帧。使用 NDJSON 瓦片，非 H.264。静止时正常心跳不计入帧率 |
| 关闭 | `await client.close()` 停止自动续租和订阅。再次使用先显式 `connect()` |

`QFR_BRIDGE_UNAVAILABLE` 或 `QFR_BRIDGE_NOT_BOUND` 表示当前未接通电脑控制桥。普通 `execute` 和 `ui.snapshot` 走独立通道。Pro 到期且密钥有效时使用普通快照。若原视频迭代器已结束，续费后核对 `keepalive()` 的 channel，再调用 `frames()`。首次身份核对或连接遇到网络中断时，SDK 在进程运行期间自动重试，等待从 350 毫秒逐步增至 8 秒。输入丢回复后只探测原连接，不重发动作。非成功返回请先检查 HTTP 状态和业务码。

开始连接时 SDK 自动生成本次的 `opening_id`。用户可以在收到会话编号前调用 `close()`。自行实现的客户端也可在 POST connect 携带小写随机 UUID v4 的 `opening_id`，若回包未到就取消，向 POST close 提交 `X-QFR-Control-Id: opening:<opening_id>`。同一次重试沿用该编号，用户重新发起连接时生成新编号。收到 `control_id` 后应使用服务端返回的编号关闭。网络彻底中断导致关闭请求未送达时，服务端会在不再续租后自行释放。

## 普通快照与 Pro 切换

`client.frames()` 只看视频，默认不产生快照费用。需要 Pro 到期后继续看普通快照时，显式传入 `client.frames({snapshotIntervalMs: 1000, signal})`。间隔按毫秒设置，0 关闭。保持同一个迭代器，SDK 会在续租确认恢复 Pro 后切回视频，等待快照期间也能立即切换。取消该订阅用 AbortSignal，用户主动断开全部连接用 `client.close()`。

每取到一张新序号的当前完整快照消耗一次按次额度。无新序号、等待首帧、历史图以及已切回视频均不扣次。静止桌面刷新产生的新序号仍可能收费。网络中断、结果未知时，SDK 以 `QFR_SNAPSHOT_UNKNOWN` 暂停本次轮询，先查余额再决定是否重新订阅。老服务没有声明 `conditional_snapshots: true` 时返回 `QFR_CONDITIONAL_UNAVAILABLE`，不会退化成反复请求付费快照。

原始接口在普通通道调用 `GET /control/frame?after_seq=0`，后续传上次返回的 `frame.seq`，更换 control_id 后从 0 重置。HTTP 200 且 `unchanged: true` 时没有图像，保留原序号。此模式用于普通通道，视频通道会返回 `mode: "video"`。要在任意通道主动取一张快照仍可直接调用无参数的 `GET /control/frame`，用 `current` 和 `complete` 判别历史图。

## 图块传输

以 `frame.width` 和 `frame.height` 作为桌面与输入坐标的尺寸。部分主机为 JPEG 在底部补齐块行，例如 1080 行桌面编码为 1088 行。若 `rect.encodedHeight` 大于 `rect.h`，只把 JPEG 左上角宽 `rect.w`、高 `rect.h` 的区域按原尺寸画到 `rect.x, rect.y`。不要把填充行缩放进桌面。完整二进制快照的 `X-Bridge-Frame-Encoded-Height` 和 `X-Bridge-Frame-Height` 分别给出编码高度与逻辑高度。

原始 HTTP 客户端不传额外请求头就能收到独立完整画面。新版 SDK 默认请求复用上帧未变的 JPEG，返回给调用者的 `frame.rects` 仍可独立重绘。可用 `createClient({...,tileReferences:false})` 关闭。服务端不支持协商时会继续发送完整画面。静止时不重复生成新帧。

自行解析时只在 `GET /control/stream` 的请求和响应都带 `X-QFR-Frame-Format: rect-refs-v1` 时启用。每条连接的第一幅画面都带完整图块。若某条消息有顶层 `baseSeq`，它必须等于上一幅已还原画面的 `frame.seq`，且两帧宽高一致。将 `frame.rects` 内的非负整数替换为上幅画面对应下标的图块对象，从零计数。对象本身为新图块。严格按顺序重绘。心跳和状态不改变基准。不要按 seq 减一推断基准，慢接收端可能跳帧。断线后清空基准，序号或下标不符时丢弃该帧并重新订阅完整格式。SDK 自动处理，不会重放输入。

## 换钥

关旧钥、填新钥、重连、验证。密钥失效或额度耗尽时暂停操作。用户登录原账号购买或选取新订单，选择原密钥旁的换钥，再把新密钥和新说明书交付给 AI。服务端同步撤销旧钥和票据，权限沿用当前账号值。不要额外生成一把无关联密钥代替换钥。

原客户端可调用 `await client.replaceKey(newSecret,{keyId:newId})`，校验新记录的 replaces_key_id、账号和设备。因额度耗尽或密钥过期而暂停时，换钥验证通过后接回原设备和原通道，检查返回的 control。用户主动断开后换钥只验证身份，需要再次控制时显式调用 `await client.openControl()`。重启应用后按新说明书创建客户端即可。密钥过期和 Pro 过期分别处理。普通账号套餐不凭空增加 Pro 资格。

## 文件和验证

- `openapi.yaml` 描述 Bearer 控制接口和独立的控制台管理接口。后者仅限账号本人。
- `connect-schema.json` 约束接入字段。`mcp.json` 仅列 SDK 能力，未注册 MCP 服务或插件。
- 在仓库根目录执行 `node --test integrations/qfremote-ai/tests/*.mjs`。测试使用隔离账号和模拟主机。
- 服务配套条件见 [桥接部署补充](../../docs/qf30-bot/16-ai-control.md)。
