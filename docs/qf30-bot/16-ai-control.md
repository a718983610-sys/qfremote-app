# 3.0 AI 接入候选的配置和验证

下文记录源码所需条件。没有部署、没有真实客户密钥，正式验收为 0/8。

## 同机部署关系

扩展服务负责登录、密钥、额度、设置和 Pro。桥接进程只接收经授权的本机操作。两个服务要能通过私有 Unix socket 连接，文件权限验证要求二者使用相同受控服务账户。不要开放公网桥端口。已部署版本先核对基线和备份，再整体换版本。禁止只覆盖 kvm.js。

- 将 `server/assistbridge/src` 的运行依赖按 [部署清单](12-bridge-finish.md) 同步到桥进程目录。额外将 `server/product-session/{channel-open.cjs,channel-choice.cjs,lea-bridge-grant.cjs}` 放入该目录的 `product-session` 子目录。源码树的相对路径不能直接套到东京目录。静态方式不需要授予自动签发权限。
- 扩展同步 `server/ext/lea` 下全部运行时 JS，特别是 bridge-link、control-session、key-plans、key-manual、nonce-ledger 和 job-payloads。同步 server.js、license-core.js、permission-settings.js、product-session-path.js 和父目录 registration-ip.cjs。产品模块依旧在扩展自身的 product-session 目录，包含同版 lea-bridge-grant.cjs、ai-guide.cjs 和 fast-lane-gate.js。两份 fast-lane-gate.js 内容必须相同。
- 域名反向代理的 `/api/lea/` 仍指向扩展服务。保留 Bearer 和 X-QFR 请求头，尊重 `X-Accel-Buffering: no` 与 `Cache-Control: no-store`。逐行检验流转发。HTTP 入口只使用 HTTPS。
- Windows 需要与服务端版本配套，使用安装包内的后台服务和登录钩子。登录回传当前 PC 槽位的摘要。服务端再次检查账号、可见节点和有效电脑槽位，移动端槽位不能代替电脑。升级前已有电脑按正常登录流程更新记录，无需手工录入设备码。

## 本机授权

部署者一次配置服务间信任，用户无需为每次生成或更换密钥发包。服务进程必须分别配置授权。没有配齐时普通 LEA 命令仍可用。

| 变量 | 作用 |
| --- | --- |
| QFR_LEA_BRIDGE_SOCKET | 扩展使用的本机桥 socket，默认 /opt/qfremote-bridge/bridge.sock |
| QFR_LEA_BRIDGE_GRANTS_FILE | 两端相同的私有运行时文件绝对路径。仅允许扩展服务写入，目录 0700，文件 0600，不能复用其他数据文件 |
| QFR_LEA_BRIDGE_SECRET | 由密钥管理系统向两端注入同一独立随机秘密，至少 32 字符。不得与公开密钥、Pro 签名秘密或账号密码复用 |
| QFR_FAST_AUTHORITY_FILE | 扩展发布当前 Pro 授权清单。桥配置 fastAuthorityFile 指向同一私有文件 |
| QFR_ENTITLEMENT_SECRET | 两端的既有 Pro 签名秘密。不得写入源码、日志或发给用户 |

已存在 `QFR_LEA_BRIDGE_BINDINGS_FILE` 时优先沿用该只读配置，禁用自动生成的本机授权。该文件是 0600 的 JSON，rows 每行由已核实的 account、nodeId、deviceId、token 和可选的 numberedInput 组成。nodeId 采用 node// 前缀，deviceId 为电脑槽位的 64 位十六进制摘要。只有真实宿主支持 qfHostOp 时才启用 numberedInput。自动路径保守使用普通发送，不冒称宿主已执行。

自动授权只在有效控制期间刷新，独立签名，5 秒到期，磁盘只存随机令牌摘要和绑定字段。仅限指定 Unix socket 操作，无法用于管理桥。撤销或换钥后旧 API 请求立即失效，连接与画面回收需要异步完成。站点安全停控、本机拒绝、撤销和账号归属仍生效。不要把用户密钥配置成服务间凭据。

## 订单与迁移

- 默认沿用旧站点无按次上限的行为。生产方未提供每档次数，不能从价格推算。未配置时生成普通密钥不会虚构购买记录。已经按订单签发的密钥在订单源失效时不得通过换钥回到无限额。
- `QFR_LEA_ORDER_QUOTAS` 使用 JSON 对象。字段为已启用的套餐标识 d1、d7、d30、pro1、pro7、pro30 或已有历史 permanent，值为正整数或 null。系统只读取同账号已完成、审核和发放一致且仍有效的订单。普通套餐核对已激活的电脑许可，Pro 核对同一订单对应的已付费账号权益。Pro 额度到期时间不晚于原始发放和当前有效期两者中较早的一项。续费不会恢复已过期的旧额度或已消费的旧订单。多笔可选订单由用户选一笔，按订单号仅用一次。已停售的套餐不会因为此配置重新上架。
- 如使用独立履约导出，改用 `QFR_LEA_KEY_PLANS_FILE`。由可信支付进程独占写入，限制读取权限，根字段 orders 为数组。行字段包括 status=paid、account_id、device_id（裸节点编号）、order_id、quota_limit、expires_at（Unix 毫秒或 null）。换钥订单同时填 replace_key_id。签发时按账号、设备、原密钥和指定订单复核。已用或到期的订单自动从候选中移除，多笔时由用户选择，重复编号会停用异常清单。与上一项互斥。
- 本地 JSON 台账需单写者，不能多实例同时持有同一数据目录。升级与回滚整套备份密钥、权限、订单、绑定和任务目录，包括大结果独立存储。不得恢复已撤销凭据或已消费的订单。
- 每个下发的命令或批量步骤、控制输入、成功的控制快照计一次。网络已提交但结果未知时按已提交计。状态查询、保活和视频帧不逐帧扣次。Pro 始终来自有效账号授权。

## 连续画面验证

从仓库根目录执行下列本机测试。需要 FFmpeg 和测试依赖。两次使用相同的 1080p 测试图，变化区域为 160×120，每 120 次更新重发整图，检查还原后每个 JPEG 的字节，并在模拟掉线后重新订阅。

```sh
QFR_TILE_REFS=0 QFR_HD_MS=60000 node --test integrations/qfremote-ai/bench/hd-transport.cjs
QFR_TILE_REFS=1 QFR_HD_MS=60000 node --test integrations/qfremote-ai/bench/hd-transport.cjs
QFR_HD_MS=2160000 QFR_MOVE_MS=200 node --test integrations/qfremote-ai/bench/hd-transport.cjs
QFR_SCENE=whole QFR_HD_MS=60000 node --test integrations/qfremote-ai/bench/hd-transport.cjs
```

第四项使用连续全屏变化，单独核对流量。scheduledFps 排除首次刷新及补帧。第三项跨越桥接会话的 30 分钟自然边界。需看到新的会话仍在原设备、可以继续提交键盘、主动关闭后无会话。统计的流量为 NDJSON 正文，耗时为本地 HTTP 请求到发送层应答。测试图预先编码，没有真人桌面、外网、实时编码或物理按键回执。全屏持续变化时不可沿用局部变化的节省比例。协商及兼容见 [SDK 说明](../../integrations/qfremote-ai/README.md)。

## 高频控制与回退

防重放记录保留 10 分钟。升级时保留旧 `nonce-seen.json` 和同目录的 `nonce-seen.json.d`，新增请求按分钟追加，启动时合并。损坏或不可写时返回 `503 QFR_REPLAY_STORE_UNAVAILABLE`，新动作尚未派发。先修复存储，避免清空历史。

若需回退到只读旧快照的版本，先停写扩展并备份完整数据目录，再用当前版本执行 `node server/ext/lea/nonce-ledger.js --checkpoint-offline /绝对路径/LEA数据目录`。确认退出码为 0 后才切回旧程序，保留分段文件，复测最近请求不会二次执行。这个工具只合并防重放窗口，不回退订单、密钥或任务格式。

## 上线前复验

1. 先用独立测试账号在签名安装包完成干净安装、自启、登录、设备列表、移动网络下的网页和安卓点连。检查锁定、退出账号、主动停止后不会继续操作。
2. 实测东京冷启动、复用和 35 分钟以上控制，覆盖切后台、切网络、无变化桌面和宿主重启。分开记录连接、首帧、提交、宿主确认、屏幕变化的时间。202 不能计入宿主执行成功。
3. 用真实测试订单验证换钥操作、旧钥和旧票据、额度、Pro 到期与恢复。分别撤销密钥和关闭权限，确认没有遗留按键或旧画面。多设备用户不得串机。
4. 测试发布的实际帧数、编码和 CPU。当前 AI 接口为 NDJSON 瓦片流。目标 60 帧，不能将请求帧率、本地注入率或心跳当作真实显示帧率。

### 断线时如何避免重复操作

对 `/execute` 和 `/batches`，一次操作始终使用同一把 API 密钥、同一设备和同一个 `Idempotency-Key`。每次 HTTP 重试仍要使用新的时间戳和 nonce。只在请求内容完全相同时复用幂等编号。批次先校验全部命令名称和权限，实际执行仍按步骤计费，执行中可能部分成功。

若返回 409 和 `job_id`，查询 `GET /api/lea/v1/jobs/{job_id}`。不要让超时、取消、断线或结果未知触发重复点击、输入、粘贴。返回 `QFR_LEA_IDEMPOTENT_MISMATCH` 时核对设备与原始请求。原任务结果没有核实前，不要换一个编号再次执行。缓存仅在服务端保留期内有效。
