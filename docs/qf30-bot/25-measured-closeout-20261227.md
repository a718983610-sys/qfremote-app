# 本轮实测与交付清单（2026-12-27）

## 1. 快照全拒（现场 503）已正确修

前版把"编码高必须等于逻辑高"当成完整判据，真实 1920×1088 全屏帧被拒，所有快照 503。

现规则：宽度必须等于逻辑屏宽；编码高 **≥ 逻辑高且最多多 32px**（MCU 补齐）算完整；**短于屏幕一律拒绝**，旧 1920×984 帧在 1080 屏下仍不能冒充。

实测（`video-field-fixes-20261226.test.cjs`）：真实 Bridge 路由连续 **10/10 次** `GET /session/:id/snapshot` 全部 **HTTP 200**，每次 JPEG SOF **1920×1088**、`X-Bridge-Frame-Encoded-Height: 1088`、`X-Bridge-Stale: false`、无 `snapshot-dimension-mismatch`。

## 2. 开会话分段与提速

分段计时显示首帧段 = 静默窗 + 刷新验证。把 500/250ms 收到 250/150ms（可配），并按静默窗轮询而非固定 150ms 过冲；`openTimings` 新增 `firstFrameQuietMs`、`firstFrameRefreshMs`。

本地 loopback（假 MC，1920×1080 逻辑屏 + 1920×1088 真实 SOF 全帧，5 次取中位）：

| 场景 | 改前 | 改后 | 分段（改后） |
|---|---|---|---|
| MC 0ms 延迟 | 1020.9 ms | **558.5 ms**（max 583.9） | ack 1–5 / connect 72–112 / 首帧静默 235–259 / 刷新验证 222–224 |
| authcookie+nodes 各 100ms | 1114 ms | **652.2 ms**（max 654.7） | ack 1–2 / connect 170–186 / 静默 238–243 / 刷新 220–222 |

全部 5/5 HTTP 200。**这是本地夹具，不是东京实测**；现场 17.86→21s 的主因是 1088 全屏帧被判非关键帧，`settleInitialFrame` 要等满验证期限，现已按上节修正，需父线部署后复测。

## 3. 持续流 10 分钟

现场"约 120s 断流"有两个真因，均已修：

- 250ms 权益复核与 fast-session `gate()` 没有"已 pin 身份 + 联网签名权益仍允许"的宽限，短票（120s）一到期就 `FAST_LANE_REVOKED`；
- `frame-plane` 把 1920×1088 全帧判 `FRAME_UNREADABLE`，首帧永不发布；
- 只看画面不下指令的会话被 120s `idle-timeout` 回收（现按"已送达完整当前帧"每秒至多续命一次，源停流仍过期）。

另加：新帧优先、>20fps 丢弃中间帧不排队、背压期间只留最新帧；新增 `deliveredFps` / `bytes` / `avgFrameBytes` / `pacedSkips` / `viewerTouches` 指标。

实测（300KB 巨帧、1920×1088、139ms/帧）：

| 时长 | 帧数 | 帧率 | 间隔 mean／p95／max | 抖动 | 总写 | 异常结束 | 权益掉线 |
|---|---|---|---|---|---|---|
| 180 s | 1291 | 7.17 fps | 139.5／142.2／182.5 ms | 2.07 ms | 517 MB | 0 | 0 |
| **600 s（10 分钟）** | **4300** | **7.17 fps** | **139.5／141.8／150.1 ms** | **1.87 ms** | **1.72 GB** | **0** | **0** |

10 分钟档 `continuousMs=600001`、`ends={}`、`pacedSkips=0`、`viewerTouches=538`、首帧 15.9ms，原文 `交付证据-20261227-正式验收推进/video-soak-600s-final.log`。

单帧 400KB × 7.2fps ≈ 2.9MB/s 是带宽瓶颈本身；服务端只做不积压，减少字节只能靠被控端档位（`remoteJpegQuality`/`remoteJpegScale`/`remoteFrameTimerMs`，已配置化，默认维持 q50/1024/100ms 历史值）。

## 4. 残留/复用旧会话断流

新增 `fast-resume-stale-stream.test.cjs`（2/2 通过）：断流后重订阅必须拿到新的完整当前帧；旧流被替换时必须真正释放且不再收帧；第三次结束不得留下复活旧流的处理器。

## 5. 回归

- `server/assistbridge/tests/*.test.cjs`（除 soak）**193/193 pass**，soak 单独按档位跑。
- 主题、网站、账户、Pro、权限、Windows 安装/更新、反馈 16/4 等前轮结果不变（见 22 号文档）。

## 6. 缺口（需要外部输入，不冒充）

- 东京现网部署与复测、真机（`adb devices` 仍空）、Windows 受信证书与旧伴随件批准、真实账号/邮件/15 天时钟。
- 用户提到的"剩余 122 项"清单原文不在本会话与仓库中（仓库只有 80/31/483 三张表）。本轮按可核验缺陷推进；请给出编号清单或表文件路径，我按编号逐条提交。
