# 视频流 / 快照 / 输入故障修复（2026-12-26 · V8 现场回归）

本文件只写本轮实际改到代码并有本地测试的点；**正式验收仍 0/8，真机/真实宿主回执/真实三组样本仍缺，未部署未发版未合 main**。所有测试为本机 fixture/loopback，不是真机成绩。

## 1. 修掉的字段缺陷（现场报告逐项）

### 1.1 `wheel` → 400 `bad-mouse-params` / 快通道 `bad-kind`
- 原因：`_routeMouse` 只允许 `click/move/down/up`；`_emitFastAction` 只支持 click/down/up/move/key*；全库没有滚轮编码。
- 修复：
  - 新 `input-wheel.js`：把 API 的 `deltaY`（浏览器习惯：正=向下，单位格；|值|≥120 按一格折算，限幅 ±30 格）转换为 MeshCentral 的有符号 delta，并编码成 12 字节滚轮包 `00 02 00 0C 00 00 xH xL yH yL deltaH deltaL`（与 MeshCentral `agent-desktop-0.0.2.js SendMouseMsg SCROLL` 一致）。
  - `kvm.js`：`makeEnc.mouseWheel`、`InputChannel.wheel(x,y,delta)`；`requestHostOp` 的 `qfHostOp` 带上 `deltaY/steps/delta`（此前只带 opId/kind/x/y/code，宿主根本拿不到滚轮步长）。
  - `bridge.js`：`/mouse` 接受 `action:'wheel'`（字段 `deltaY/dy/delta/notches/amount/wheel` 任一）；`/batch` 的 `_validateBatchAction`/`_emitBatchAction` 支持 wheel；`_emitFastAction` 支持 wheel。
  - `ai-fast-routes.js`：`/ai/op` 与 `/fast/input` 透传 delta 字段。
  - 水平滚轮明确返回 `wheel-horizontal-unsupported`（MeshCentral 旧协议只有竖直滚轮），不再是含糊的 `bad-mouse-params`。

### 1.2 `Ctrl+T` → 400 `bad-key-params`
- 原因：`APPROVED_COMBOS`（allowlist-v1-14）不含 `17:84`。
- 修复：加入 `17:84`，策略版本 `allowlist-v1-15`；其余未批准组合仍拒绝。`isApprovedCombo` 等只读导出供测试。

### 1.3 `click` 仅移动、不按下
- 原因：`InputChannel.click()` 注释写“move(flush)+down+up”，实际只发了 down/up；在部分 MeshAgent 构建上按键事件按当前位置生效，于是只看到指针被放到目标。
- 修复：`click()` 先发显式 move 包，再 down、再 up，三段各自带 partial 计数；失败语义不变。

### 1.4 持续流约 120 秒后断、随后 409（`FAST_CLOSED` / `TIMEOUT`）
- 原因一：权益票默认 120 s 到期，流内 `valid()` 每 250 ms 重新 `verifyTicket`，过期即 `dropFast` + `FAST_LANE_REVOKED`；之后输入为 409。联网签名的实时 authority 其实仍然允许同一身份。
- 修复一：`verifyTicket` 过期时仍返回已验签 `claim`；`ai-fast-routes` 对“已 pin 的同账号/设备/密钥 + 当前签名 authority 仍 allow”的旧票给予同一快速通道继续权（流 `valid()` 与请求入口一致）。**新请求、新身份、改签名/改 keyId、authority 拒绝仍照旧 403/503**；撤销/到期会在 250 ms 复核里停流并释放。
- 原因二：瞬态断流（CLIENT_CLOSE/WRITE_FAILED/BACKPRESSURE_RESET）把 `fastOpened` 置 false，下一次 `/fast/input` 返回 409 `FAST_CLOSED`，必须客户端先重开流。
- 修复二：`/fast/input`、`/fast/batch` 与 `/fast/stream` 一样可在 `fastLaneResumable` + 仍有效票/authority 下自动恢复同一会话；显式 `/fast/close`、撤销、到期清除 resumable，仍不会自动接回。
- 原因三：宿主回执默认期限 200 ms 对真实往返太短，超时即 409 TIMEOUT。
- 修复三：`hostReceiptDeadlineMs` 默认 **1200 ms**（配置项 `hostReceiptDeadlineMs`，50–10000 可调）；超时/迟到仍不记成功。
- 原因四：上一条输入在等回执时，下一条立刻 409 `INPUT_BUSY`（“AI 速度拉满”时几乎必现）。
- 修复四：`fast-session` 把输入改为会话内 FIFO 串行队列（上限 128，超限仍 `INPUT_BUSY`），不再因“正在等回执”直接拒；batch 与单输入仍绝不交错。

### 1.5 首帧超时
- 原因：新流 plane 没有完整帧时，只有一次 `_requestSharedRefresh('fast-stream-open')`，之后要等 5 s watchdog 才重试，1 s 目标必超。
- 修复：流定时器在第一帧到达前每 500 ms `plane.requestKeyframe()` + `_requestSharedRefresh('fast-first-frame')`；第一帧后回到原 1 s watchdog 节流。首帧仍必须是完整、新鲜、非窄条的真实帧，不伪造。

## 2. 本轮新增/修改测试

新 `server/assistbridge/tests/video-field-fixes-20261226.test.cjs`（7 用例）：
- 滚轮归一化与 12 字节包 bytes（上/下、符号、折算、越界、水平拒绝）；
- `InputChannel.wheel` 包 + `click` 的 move→down→up 顺序；
- Ctrl+T 批准、未批准仍拒、策略版本；
- `/batch` 校验与 `_emitFastAction` 的 wheel；
- 两个连续 fast op 不返回 INPUT_BUSY 且按序完成（第一条仍等待时第二条排队）；
- 过期票在已 pin 身份 + 在线 authority 允许下流/输入继续；换 keyId 403；authority 撤销 403；
- 宿主回执默认 1200 ms。

后续补充（同日）：真实 `/fast/open` 已接入双通道裁决并新增 1 条 HTTP 集成用例（该文件现 8/8）：有效 Pro 无选择必须 409 询问；`channel=video` 才开快速通道；`channel=snapshot` 返回快照且不得置 `fastOpened`；普通、Pro 过期、Pro 撤销均由签名 claim 直接返回快照与 `NOT_PRO`/`PRO_EXPIRED`/`PRO_REVOKED`，不询问、不默认视频。桥部署集合同步补上既有 `input-wheel.js` 与本轮 `product-session/channel-choice.cjs`、`channel-open.cjs`（`bridge-deploy-set` 1/1）。

### 1.6 快照底部 96 像素缺失（根因已复现并修复）

根因：Windows 任务栏隐藏/显示会让工作区尺寸在 1920×984 与 1920×1080 之间切换。`kvm.js` 收到 cmd7 新尺寸时只改了 `screenW/screenH`，没有丢弃旧尺寸的 `fullFrame`。于是旧的 1920×984 JPEG 被新的 `height=1080` 标注继续当作完整快照返回；客户端按 1080 拉伸，底部正好缺 96 像素；`_snapshotDeltaDirty`/健康字段随后也会落到 stale/503。另 `snapshotResponse` 只信 `snap.width/height`，没有核对 JPEG SOF。

修复：① cmd7 尺寸变化时清空旧 `fullFrame`/`lastRegion`/刷新时钟，置 delta 失效，等待真实新尺寸关键帧；同时更新 InputChannel 的坐标尺寸。② `kvm.snapshot()` 校验缓存帧记录尺寸必须等于当前屏幕尺寸，否则不作为帧返回。③ `snapshotResponse` 解析 JPEG SOF，编码尺寸与报告尺寸不符时返回 `dimension-mismatch` 且绝不返回旧像素；桥路由映射为 503 `snapshot-dimension-mismatch`（下次请求重新取关键帧），不再谎报完整/新鲜。

回归：`video-field-fixes-20261226.test.cjs` 新增「1920×984 → 1920×1080，旧图不得重标为完整快照，真 1080 关键帧恢复」；该文件 **8/8**，`frame-plane.test.cjs` **15/15**，`bridge-deploy-set.test.cjs` **1/1**。502/503 的真实 Tokyo 现场日志仍缺，本轮只对已复现的 geometry-mismatch 根因作修复，不把失败码用放宽校验的方式清零。

改既有测试（语义更新，不是放松断言）：
- `frame-plane.test.cjs` “stream socket loss…”：瞬态断流后同一 pin 的有效票输入现在 200 成功；显式 `/fast/close` 后仍 `FAST_CLOSED`。
- `video-watchdog.test.cjs` “a batch must not interleave…”：并发输入改为排队（不再立刻 INPUT_BUSY），仍断言 batch 执行期间无穿插。

本轮实跑（Node v24.22.3，本机）：上述新文件 7/7；`frame-plane` 15/15；`video-watchdog` 19/19；`fast-isolation-20261225` 6/6；`speed-lane` 3/3；`bridge-fix-20261225` 10/10；`device-fast-negative` 3/3；`host-receipt` 12/12；`host-receipt-send` 2/2；`video-experience` 10/10；`video-service` 11/11；`video-http` 1/1；`video-negative` 8/8；`video-compositor` 10/10；`video-loopback` 1/1；`video-tile-validate` 4/4；`video-soak`（QFR_SOAK_MS=3000）1/1；`product-session`：channel-choice 9/9、channel-open 8/8、gateway 30 pass/1 skip、web-keepalive-policy 12/12。

## 3. 仍未修/未证（不冒充）

- 现场报告里的 **“快照漏底部 96 像素”** 与 **“502/503 stale unhealthy”** 没有现场原始日志/截图/屏幕尺寸，本轮未能在本地复现为确定根因；没有改 `kvm.snapshot()` 的新鲜度口径（继续拒绝 stale 冒充新帧），也没有把旧帧/窄条放宽。需要现场 `/snapshot` 响应头（`X-Bridge-Frame-Width/Height`、`X-Bridge-Desktop-Health`、`X-Bridge-Frame-Complete`）、宿主屏幕尺寸及首帧 JPEG SOF 尺寸后再修。
- 真机三组（普通/有效 Pro/到期）、五段/60 s、真实宿主 `qfHostReceipt`/物理松键回读、QFCore 原生 H.264 仍未取得；本地 fixture 回执不是宿主真回执。
- 未部署、未发版、未签名、未合 main；正式 0/8、八门 HOLD 不变。
