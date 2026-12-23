# 桥与桥接深度检查（2026-12-23）

分支 `bot/qf-bridge-deepcheck-20261223`。基线是第十批头 `2d1d37f9084d003a7373848c36a5812af39b45cc`。没有合并，没有部署，没有签名，没有上架，没有改 `server/friends/friends.html`。正式八项验收仍是 0/8。这不是真机验收。

## 修了什么

| 问题 | 处理 |
| --- | --- |
| 自动确认轮询被当成 agent 运行，每日上限一到就跳过，开会话停在 opening | `ack-budget.js` 把轻量轮询标成不算次数。上限跳过的是 agent 那一笔，轻量轮询照样 ACK。负测先证明只走 agent 会超时，再证明轻量确认后 `waitAck` 成功且次数不变 |
| 主动断开、本地掐断、主人掐断、撤权仍给出可以重开的建议 | `bridge.js` `_reconnectAdvice`：这些原因 `autoReconnect: false`。网络类失败仍建议接回同一台。十分钟内健康失败到顶则改为人工核查，不再自动接 |
| 令牌没有设备边界，过期记录仍能通过校验 | 新签发必须带 `boundNodeId` 和到期时间。对不上这台设备就 403。过期、撤销、没令牌、view 令牌去开会话或加白，都拒绝。说明书不含秘密 |
| 看门在环境重启后会丢掉转发，也能起两份 | `watchdog.py`：死掉的 pid 可以接手并只拉起一次；活着的 pid 算重复，拒绝；`STOP` 文件不许启动，并停掉已经拉起的子进程。游标只增不减，并报告是否还新鲜。令牌读法没改，也不打印 |

## 后端流和浏览器

主路径是后端流：session、快照、鼠标、键盘、逐键文本、剪贴板、文件块。浏览器里打开 QFR 远程只辅助，`FRONTEND_QFR.role` 固定是 `auxiliary`。

控机先走内置。内置还能用就不进桥。内置不能用时，要父线批准一次，只给这一步；这一步结束就切回内置并在结果里写通道。已经用过的批准不能再开下一步。

分段计时按段返回，不折成一个总数。截图不能当直接画面。同一帧超过阈值记冻结。权限从允许变成拒绝、但上报仍说成功且没有错误时，记 `PERMISSION_SILENT_FAILURE`，不把静默当成还允许。

## 没改完的，文件级

| 卡点 | 原因 |
| --- | --- |
| `bridge.js` `_routeOpen` 仍接受没有 `boundNodeId` 的旧 assistant 令牌 | 现有 MG-09 夹具和已经发出的令牌都没有这个字段。改成一律拒绝会让那些测试和现网旧令牌全部 400/403。新签发 `issueDeviceToken` 不能再发无绑定令牌。带了绑定却对不上设备的，已经拒绝 |
| `kvm.js` 没有文件帧，`/text` 仍恒 403 | 文件完整性只在 `stream-bridge.js` 校验。没有把它塞进键鼠发送，避免改动现网输入时序。逐键文本走 `/key`；整段 `/text` 继续关闭 |
| `bridge.js` `_unifiedHealthAdapter` 仍是现场关闭画面的那一层 | 新的冻结和权限检测没有接进 10 秒节拍。那一层有既定裁决，再加一个关闭器会改会话时长。检测函数给后端复查用 |
| 剪贴板正文仍可能出现在 GET 响应里 | 现有 `_routeClipboard` 会回 `text`。这次没有改响应形状，避免打断已有调用方。审计仍然只记长度和哈希 |
| Windows B2 | `tools/win-package-check/b2-companions-sha256.json` 仍是 `PENDING_PARENT_B2`，SHA 仍是占位。未签名安装包不是 3.0 阻塞项，但这不是绿 |
| 真机 | 白名单、nodeId、东京转发、画面冻结都没有在真实设备上跑过 |

## 负测

- `server/assistbridge/tests/bridge-deepcheck.test.cjs`
- `ops/assistant-api/test_watchdog.py`
- 既有 `server/assistbridge/tests/poller.test.js` 仍要求令牌不进 argv
