# 第八门全链补证登记（2027-01-02，候选分支 candidate/gate8-fullchain-20270102）

正式口径不变：正式 2/8，八门 HOLD。本文件是候选证据登记，不自称正式通过；
不合 main、不切生产、不删 MC、不部署，config 默认仍 legacy。

基线：candidate/gate8-qfcore-bridge-20270102 头
`0e291a0a607362d8fe110a676a0659c17277d7dc`。本分支在其上施工，
包组件摘要以内容寻址（见下），对应提交即包含本文件与 manifest 的提交。

## ① 实际分发包唯一身份（assistbridge）

- 机器可读清单：`docs/qa/gate8-assistbridge-package-manifest-20270102.json`
  （逐件 path/size/sha256 + 外部组件占位）。
- 生成/复算：`node server/assistbridge/tools/package-identity.cjs`
  （加 `--tar <out.tar.gz>` 同时产出确定性 tarball 并登记其 SHA-256）。
- 组件构成（仓内 40 件，802,770 B）：
  - 源码：`server/assistbridge/src/*.js`（36 件，含 `qfcore-channel.js`
    适配层与 `mc-session.js` 守卫）、`host/*.js`（2 件）、`poller/*.js`（1 件）；
  - 配置模板：`server/assistbridge/config.example.json`（1 件，
    transport 默认 legacy，qfcore 字段空置待运营填写）；
  - 测试不入分发包（`server/assistbridge/tests/` 排除）。
- 外部组件（不在本仓，占位登记，身份未完整）：
  `qfcore-controller`、`qfcore-account`、`qfcore-server`、`qfcore-agent`
  四个内核二进制的 version 与 SHA-256 须由内核线在打包时钉入 manifest
  的 `externalComponents`，在此之前 `identityComplete=false`，
  不得把本登记当作完整分发包身份。
- 摘要算法：packageDigest = SHA-256（对仓内组件按 path 升序拼接
  `"<path>\0<sha256-hex>\0<size>\n"` 的 UTF-8 字节串）。
- 本次登记值：
  - packageDigest：`f8465b7033560fc4138f28c0dc2965cc5a7e9d0d6ea16790479e47489b4f9b2f`
  - 确定性 tarball（仅仓内组件，sorted/uid0/gid0/mtime0/gzip -n，
    本地两次打包字节一致）：SHA-256
    `2fda910f5b0fd3815e700494384f4be19d3ed6a27e47ba6bcfb3417f1f68799e`
  - 构建方式：无编译步骤（Node 源码直发）；tarball 为上述确定性打包。

## ② 该包自身业务链无 MC 运行依赖（适配层 input 补齐）

适配层 `QfcoreChannel` 现覆盖 listDevices / connectFrames /
clipboardGet / clipboardSet / fileGet / filePut / **input**（本轮新增）。

input 契约（与内核线约定形状；内核侧 controller `input` 命令在补，
若其最终参数不同，以内核线登记为准并同步改本节）：

```
qfcore-controller input --device <id> --events '<JSON array>' \
    --server <host:port> (--test-keys | --provision-file <f> --server-cert-der <f>) [--account <a>]
```

事件对象（按序由宿主 agent 执行）：
`{type:'move',x,y}`、`{type:'click',button:'left|right|middle',x?,y?}`、
`{type:'wheel',dx,dy}`、`{type:'key',key,down?}`、`{type:'text',text}`。
未知类型/畸形字段在 spawn 前 fail-closed（`QFCORE_INPUT_INVALID`）；
超时/AbortSignal 贯穿 `_run`；controller 失败如实抛
`QFCORE_CONTROLLER_FAILED`，不回退 legacy。返回值
`{events, acked, line}`，`acked` 解析 controller 输出 `acked=<n>`，
无该字段时为 null（不冒充已确认）。

守卫不变：qfcore 模式下 mc-session 三入口（login/connectControl/
connectRelay）仍拒拨 legacy（`LEGACY_TRANSPORT_DISABLED`）。
测试：`node --test server/assistbridge/tests/qfcore-channel.test.cjs`
11/11（新增 5：input 契约与无 8443/control.ashx/meshrelay 字面、
校验 fail-closed 不 spawn、失败只抛不回退、Abort/超时、守卫仍拒）。

独立脱敏原件（该包自身成功业务链实跑记录）仍缺：须内核线 controller
`input` 落地后，在隔离环境以本包组件跑通
list-devices→connect→input→clip/file 全链并留脱敏原件，本轮未冒充。

## ③ 三类同头 CI

（运行号在触发后登记于本节；未触发的写明原因，不冒充已跑。）
