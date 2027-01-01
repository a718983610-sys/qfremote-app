# QFRemote 3.0 视频深优化候选报告

功能/性能实测：2026-12-31 至 2027-01-01；最终源码进程内资源与延迟复核：2027-01-01。状态：**候选代码与证据交付；真人“直接上手”目标尚未验收，正式仍 0/8。** 未合 main、未部署生产、未开注销执行开关、未改 license 冻结件、正式版本号、下载清单或 Apple 文件。

本轮修复 **19 个应用侧原有真问题 + 1 个独立内核原有真问题**，另修正 **1 个候选阶段引入的批次回执回归**，均逐件提交，后者不算原有产品问题；另有 2 件明确标为新增能力的提交，不冒充既有漏洞。相关回归实跑 **1343 个不同测试通过、0 失败**；Rust **67 个不同 ignored 未运行**。长跑和基准重复执行另列，不重复累加成测试数。仍有 **8 项未闭**，其中 5 项设计/接线、3 项材料/验证。

## 1. 源码、基线与交付

- 应用分支 `candidate/codex-video-deep-opt-20261231`：开工来源 `origin/codex/video-stability-3.0` 的 `b7a1293b572952941ecb17786415091c6a7329dc`，不是旧审计候选整支导入，也不是声称等同现网。实际运行源码锁定 `a233b4785631a309b6893451b9507c74bebaa2fc`；25 个代码/测试提交，加交付报告/证据提交共 26 件。最终完整分支头见交付消息和远端 ref。[完整代码提交表](COMMITS.tsv)。
- 内核仓库 `a718983610-sys/qfcore` 同名分支：基线 `1be20e378a2dfbb79a832ad05161ded79e91e291`，代码 `3ccd848c684fe3523f98aa85397d5bf318b205c5`，交付头 `a087ddee9ab0e7aadca121ebf0ccb2caf9f98c9e`，2 件提交。
- 开工核对的应用 main 是 `f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa`，3.0 是 `6d2b2f65be564bdca28beb2d76ca4ffbab1bc69d`。没有在 main 上施工。最终交卷复核视频来源已前进到 `760d0a4c103b51f4e91c1e6b2808ea5b9459c461`，包含 53e877de/5243e96a 及随后 5 件 Windows 修复；仓库内三方试合确认 **kvm.js close() 有冲突**，原样登记，不整文件覆盖新来源。
- Muse 明确不提供生产 SSH/密钥/真宿主入口，授权先按仓库推进，并由父线交卷后对齐现网。本报告没有将来源分支、任务书的 17.2/47.1/2fps 或模拟结果冒充现网实测。现网仍未取字节，也未运行生产命令。

改动的运行时代码及 SHA256 见 [PROVENANCE.json](PROVENANCE.json)，完整文件清单见 [FILES.tsv](FILES.tsv)，挑件依赖见 [PICK-LIST.md](PICK-LIST.md)。服务端逐文件意图、冲突点、部署前核对、部署顺序和回滚办法见 [SERVER-CHANGES.md](SERVER-CHANGES.md)。**不能直接部署本候选整文件包**。

## 2. 真问题的复现与修复

表中“父/修后”是独立 worktree 中，把当前回归测试放到该修复的实际父提交及修复提交上分别实跑；不是事后只在新版本跑绿。数值是该组测试通过/失败数，不是漏洞数。原有 19 组共 38 次、候选回归 1 组共 2 次结果均符合预期；完整提交号在 COMMITS.tsv、evidence/parents/results.json 和 evidence/parents-batch/results.json。

| 问题 | 复现行为与修正 | 修复提交 | 实跑证据 |
| --- | --- | --- | --- |
| A01 | 静态重复包仍递增画面序号、重复发送和消耗快照额度；相同覆盖/字节只更新源观察，不算新画面 | `5d7d8d80` | [父 0 过/2 败](evidence/parents/parent-static.tap) → [修后 2 过/0 败](evidence/parents/fixed-static.tap) |
| A02 | 小幅/纯色真实 JPEG 被猜成锁屏而否决键鼠；图像启发式只展示，保留真实输入锁和 API 权限 | `a145c117` | [父 1 过/1 败](evidence/parents/parent-picture-input.tap) → [修后 2 过/0 败](evidence/parents/fixed-picture-input.tap) |
| A03 | 静态 5 秒后丢掉完整桌面，后续小 delta 等不到基底；年龄不清空像素；真实缺块/尺寸变化仍恢复 | `23ec2f06` | [父 0 过/1 败](evidence/parents/parent-static-idle.tap) → [修后 1 过/0 败](evidence/parents/fixed-static-idle.tap) |
| A04 | 客户端接收倒退帧序号并可能回退画面；拒画旧序，重订阅原设备，不重发输入 | `03625c68` | [父 0 过/2 败](evidence/parents/parent-frame-order.tap) → [修后 2 过/0 败](evidence/parents/fixed-frame-order.tap) |
| A05 | 完整帧须再等安静期，持续变化时 frameComplete 为 false；像素覆盖与 quiet/settled 观察分开 | `7ce89df1` | [父 0 过/1 败](evidence/parents/parent-structural.tap) → [修后 1 过/0 败](evidence/parents/fixed-structural.tap) |
| A06 | 已有 base+delta 却强求宿主整帧刷新，普通快照失败；按实际覆盖合成；CPU 编码放 worker，主线程仍能输入 | `931a8eaf` | [父 0 过/2 败](evidence/parents/parent-snapshot-compose.tap) → [修后 2 过/0 败](evidence/parents/fixed-snapshot-compose.tap) |
| A07 | cmd88 光标形状和隐藏信息被丢弃；独立光标消息/SDK/CSS 形状；没有宿主 XY 就明确为空 | `735b0597` | [父 0 过/1 败](evidence/parents/parent-cursor.tap) → [修后 1 过/0 败](evidence/parents/fixed-cursor.tap) |
| A08 | 观察回执的 deadline 被误作宿主输入过期；只让观察超时，继续提交被授权输入 | `1f4b18b0` | [父 0 过/1 败](evidence/parents/parent-receipt-deadline.tap) → [修后 1 过/0 败](evidence/parents/fixed-receipt-deadline.tap) |
| A09 | 完整旧观察因年龄被拒，刷新暂不可用也看不到桌面；保留完整像素和原始年龄，刷新仅尽力 | `bef26a40` | [父 0 过/1 败](evidence/parents/parent-snapshot-age.tap) → [修后 1 过/0 败](evidence/parents/fixed-snapshot-age.tap) |
| A10 | 回执缺失自动发送 key-up/mouse-up，中断长按/拖拽；缺证明只未确认；真实撤销/断开仍清理 | `5b508782` | [父 0 过/2 败](evidence/parents/parent-held-input.tap) → [修后 2 过/0 败](evidence/parents/fixed-held-input.tap) |
| A11 | 内部 1200ms 回执预算使已排队动作过期；默认无时间否决，调用方显式时限仍生效，队列预算保留 | `bed34886` | [父 0 过/1 败](evidence/parents/parent-queue.tap) → [修后 1 过/0 败](evidence/parents/fixed-queue.tap) |
| A12 | 未验签 host:true + opId 可被当作执行证据；必须由独立 verifier 证明精确会话/设备/代次/序号/时间/结果 | `1c2a51c5` | [父 0 过/2 败](evidence/parents/parent-verified-execution.tap) → [修后 2 过/0 败](evidence/parents/fixed-verified-execution.tap) |
| A13 | 持续写背压仍请求宿主 60fps；只调整采帧间隔并恢复，不改画质，不假称已应用 | `72686157` | [父 0 过/1 败](evidence/parents/parent-backpressure-pacing.tap) → [修后 1 过/0 败](evidence/parents/fixed-backpressure-pacing.tap) |
| A14 | 损坏或已被外部改写的凭据文件被旧实例覆盖；写前核对原始字节，保留原件；不踢已有授权连接 | `61664007` | [父 1 过/4 败](evidence/parents/parent-credential-state.tap) → [修后 5 过/0 败](evidence/parents/fixed-credential-state.tap) |
| A15 | 发放/撤销未落盘却成功，留下内存幽灵状态；fsync/rename 失败抛错并回滚内存，可重试 | `b8d78422` | [父 0 过/3 败](evidence/parents/parent-credential-commit.tap) → [修后 3 过/0 败](evidence/parents/fixed-credential-commit.tap) |
| A16 | 旧 MJPEG 观看入口按画面年龄主动断流；年龄写进响应，完整静态桌面继续可看 | `48a16d07` | [父 0 过/1 败](evidence/parents/parent-observe-age.tap) → [修后 1 过/0 败](evidence/parents/fixed-observe-age.tap) |
| A17 | 旧 strict/RTT death/刷新失败配置可恢复健康否决；诊断不能暂停/关闭仍可写会话，真实锁/关闭仍生效 | `959ffe48` | [父 0 过/2 败](evidence/parents/parent-legacy-health.tap) → [修后 2 过/0 败](evidence/parents/fixed-legacy-health.tap) |
| A18 | 签名绑定正确仍因发布年龄/回拨时钟拒绝；验签和精确绑定照常；年龄/时钟偏移只展示 | `0a3d21b5` | [父 0 过/1 败](evidence/parents/parent-authority-age.tap) → [修后 1 过/0 败](evidence/parents/fixed-authority-age.tap) |
| A19 | 两种传输栈缺 Pong 可关闭仍可写 socket；桥和 API 服务通道都只记诊断；真实 close/error/stop 照常 | `f87a27e5` | [父 4 过/2 败](evidence/parents/parent-websocket-observation.tap) → [修后 6 过/0 败](evidence/parents/fixed-websocket-observation.tap) |
| C01 | 内核完成帧的旧分块重新占用 524288 字节；按显示器完成序号在分配前丢弃，显式重置仍可重新接收 | `3ccd848c` | [父 0 过/1 败](evidence/core-late-chunks-red.log) → [控制器 38 过/0 败](evidence/core-late-chunks-green.log) |

候选回归 R01（不计入上述原有 20 个问题）：缺回执改成不拦截之后，单条结果已经未确认，批次却仍固定写 `hostReceipt:true`；编号回执等待也会串行拖住后续派发。实际父提交 `e4fe700d` 上 1 过/3 败，修复 `a233b478` 后 4 过/0 败。批次现在分别汇总已有独立执行证据，未确认提交返回 HTTP 202；已知真实拒绝仍终止后续派发，不自动重放未知结果。[父版本红灯](evidence/parents-batch/parent-batch-unconfirmed.tap)、[修复绿灯](evidence/parents-batch/fixed-batch-unconfirmed.tap)。

A06 的同步合成中途实现还实际复现了输入主循环被阻塞，已纳入同一修复件：1280×720 真 JPEG 下，输入不能在编码中途运行。当前改成一个会话 worker/一个在途任务，补测组件缺失、worker 初始化失败后恢复重试、队列上限、断开丢弃迟到结果；主线程不承担 JPEG 编解码。它不是另算的生产问题。worker 与旧同步候选使用相同全尺寸/固定 q95，每对输出 JPEG SHA256 一致；视频原字节未改变。普通合成快照保留既有 JPEG 响应合同而必须再编码，增加有损压缩，不能称相对原始宿主像素无损；没有动态降质或缩图来换速度。

新增能力 `feat(receipt)` 是可选 V2 序号/载荷摘要签名扩展；`feat(render)` 是 SDK/参考 canvas renderer。它们分别提供所列有界场景的模拟签发/验证闭环和实际 JPEG 解码/绘制能力，**没有宣称真实 OS 签发方或三端正式入口已完成**。回执/去重缓存有界，不代表跨宿主进程崩溃后的持久执行去重保证；真实装配仍在 G5。

## 3. 测量办法与优化前后

机器：Cloud Linux，cgroup 2 CPU / 8GiB，Node 24.22.3，Chromium 156.0.8078.79，FFmpeg 7.1.5；详见 PROVENANCE.json。真宿主、物理输入设备、真实 WAN 和原生客户端均没有接入。

分段基准：同一台 Cloud，A-B-A-B，原基线 b7a1293b 对最终运行源码，**两边固定使用同一个候选参考 renderer**；实际 API/桥/SDK、Chromium JPEG 解码与 canvas 绘制。源图为相同 FFmpeg 320×180 q3 预编码测试图；夹具规定 17ms 捕获等待。故宿主采帧和实时编码未测，`sourceEncoderMs=null`。每种动作 30×2=60 样本；新 ID/热复用/首图/重连各 12×2=24 样本。分位数用 nearest-rank，24 样本的 P99 接近最大值，不能外推生产尾部 SLA。

主表轮次：**其他本任务长跑结束后的对照；共享 Cloud 本身仍不是专用性能实验机**。原始每次输入与连接样本、分段值、CPU/内存和当时 load 都保留；没有把不同阶段的 P95 相加当端到端 P95。

单位 ms；每格 P50/P95/P99。这里“画面提交”包含自动化传参和 rAF/Canvas，**不是物理屏幕发光时间，更不是宿主已执行回执**。冷开只指新控制 ID，未测原生进程冷启动。模拟窗口切换只发 Tab 并替换图案，没有真实 Windows 窗口管理器。拖拽计首个 down 至图案，不是窗口实际拖拽结束。

| 指标 | 基线/候选样本 | 基线 | 候选 |
| --- | ---: | ---: | ---: |
| 新控制 ID 建立（不是原生冷启动） | 24/24 | 30.4/260.0/377.5 | 33.4/345.3/365.9 |
| 同控制 ID 热复用 | 24/24 | 12.9/71.0/76.1 | 11.8/37.0/65.6 |
| 新控制 ID 至 JPEG 解码及 canvas 提交 | 24/24 | 69.0/597.6/605.7 | 59.5/566.8/675.3 |
| 小幅鼠标至对应画面提交 | 60/60 | 50.3/88.9/141.0 | 46.3/61.2/116.7 |
| 按键至对应画面提交 | 60/60 | 48.5/67.3/85.8 | 38.8/56.7/103.1 |
| 滚轮至对应画面提交 | 60/60 | 43.9/58.6/63.6 | 42.0/70.5/199.7 |
| 拖拽首个 down 至对应画面提交 | 60/60 | 47.3/90.0/125.8 | 49.0/93.9/191.9 |
| Tab/图案变化，模拟窗口切换 | 60/60 | 49.2/62.2/73.6 | 48.3/66.3/78.3 |
| 中断至同设备再次有协议帧 | 24/24 | 163.7/196.8/303.5 | 162.6/178.9/216.3 |

小幅移动的分段（各 60，ms）：

| 段 | 基线 P50/P95/P99 | 候选 P50/P95/P99 |
| --- | ---: | ---: |
| API 调用至模拟宿主 sendBinary | 9.1/34.4/42.9 | 7.6/17.2/71.1 |
| 夹具 17ms 捕获排程等待 | 17.4/18.6/23.4 | 17.3/18.6/41.7 |
| 瓦片解析/覆盖维护 | 1.1/3.8/4.4 | 1.0/3.3/7.6 |
| 瓦片入口至 SDK 完整 recipe | 2.3/5.8/8.7 | 2.0/4.0/11.1 |
| 自动化跨进程传参 + 解码/绘制 + rAF | 19.6/36.6/78.4 | 14.8/30.6/58.5 |

**没有证据认定所有端到端尾延迟稳定改善。** 并跑轮次中，小幅移动基线 P50/P95/P99=50.2/84.7/282.1ms，候选 51.7/154.9/449.4ms；按键基线 47.0/63.7/80.5ms，候选 49.8/103.8/320.2ms。这些较差结果也在 evidence 中。来源编码未在线，Cloud 共享负载明显，不能把差异武断归因某段，更不能以某轮较好的数字宣布真人手感达标。

### 针对 CPU 阻塞的同口径对照

这是旧候选同步合成实现对 worker 实现，不是生产 A/B。1280×720 相同 base/32×32 delta，20 次，每次避开既有 2/s 间隔后安排快照及独立按键；统计从安排输入到返回，包含事件循环排队。每次合成 JPEG SHA256 **逐样本完全相同**。

| 指标 | 同步候选 | worker 候选 |
| --- | ---: | ---: |
| 输入安排至返回 P50/P95/P99，ms | 115.2/433.9/519.0 | 5.6/32.0/106.0 |
| 输入在快照完成前返回 | 0/20 | 20/20 |
| 快照完成 P50/P95/P99，ms | 115.3/433.9/519.3 | 131.0/316.0/1319.2 |
| 测量段 CPU user+sys / 墙钟 | 4.12s / 13.72s | 4.50s / 14.68s |
| 进程高水位 RSS（含夹具准备） | 270.1 MiB | 258.7 MiB |

这个改动解决输入被编码独占的问题，没有承诺快照本身每次更快。原始样本见 evidence/snapshot-input-*.json。旧同步实现可在隔离的最终候选 worktree 应用 `evidence/reconstruct-sync-snapshot.patch` 复建后运行 bench-snapshot-input.cjs；该逆补丁只供复测，**禁止部署**。

### 画面变化率、解码、带宽与资源

静态测试每轮送 60 个相同 JPEG：基线输出 60 帧/731160 字节，候选只输出首次变化的 1 帧/12186 字节；后续 59 个重复不算新画面，也不额外扣条件快照额度。心跳和光标消息不算图片 FPS。

参考 renderer 消融：1920×1080 基底+160×120 区域、180 个变化 recipe，相同 JPEG/质量/尺寸，同一真实 Chromium。每次重复解码的实现 360 次 decode/29281.8ms；缓存+损伤绘制 19 次 decode、341 次命中/10388.7ms。submit+rAF P50/P95/P99 从 117.4/423.4/771.2ms 到 30.2/130.0/694.5ms；Chromium TaskDuration 从 18.265s 到 7.780s，观测 JS heap 9.76MB 到 3.15MB。它是参考实现消融，不能称三端官方旧版/新版或真实宿主 17.2fps 的修复证明。

10 秒 HD 真实 JPEG 字节传输基准（预编码源、回环、SDK 逐矩形 SHA256 复建校验，**没有浏览器绘制**）。输入列是 HTTP 提交 P50/P95/P99，不是执行回执。CPU 是测试子进程 user+sys/含夹具初始化的总墙钟，RSS 同样不是 Windows 宿主。

| 场景 | 接收/计划 | 变化协议帧/s | Mbps | 输入 n；ms | CPU/墙钟 | 峰值 RSS |
| --- | ---: | ---: | ---: | --- | ---: | ---: |
| 1080p 基底 + 160×120 区域变化 / 基线 | 597/600 | 59.34 | 4.27 | 43；14.8/64.3/90.9 | 6.09s / 11.41s | 146.6 MiB |
| 1080p 基底 + 160×120 区域变化 / 候选 | 599/601 | 59.40 | 4.38 | 41；20.4/129.1/265.3 | 8.17s / 12.01s | 137.1 MiB |
| 1080p 整屏动态图案 / 基线 | 598/600 | 59.30 | 63.55 | 42；19.9/91.2/152.2 | 8.86s / 11.42s | 259.0 MiB |
| 1080p 整屏动态图案 / 候选 | 598/599 | 58.97 | 63.20 | 43；20.0/58.1/143.9 | 8.14s / 11.62s | 229.3 MiB |

HD 表 CPU 与 RSS 来自 Linux `getrusage(RUSAGE_CHILDREN)`：包含夹具与离线 FFmpeg 初始化，RSS 是子进程高水位，不是各进程 RSS 之和，更不是宿主/GPU 内存。旧资源 JSON 的并跑提示是当时 wrapper 的通用文案；具体有无本任务其他长跑以对应 run manifest 为准，最终 quiet-release 使用修正后的说明。

原始 HD 图片字节均原样转发，没有用降质/缩小分辨率换吞吐。持续背压只请求改变采集间隔；Mock 源不会执行该请求，所以这些 FPS 不能作为带宽自适应已在真宿主生效的证明。固定预算、丢弃旧 recipe、断开清缓存等有实测；真实网络恢复后的源速率、CPU/GPU/长时间内存仍在 G7。

任务书所列“17.2fps 真实画面、47.1fps 含光标感知、快照约 2fps”**没有现网/真机复核**。本轮不以合成 60/s 替代这三个现场指标；普通快照既有 2/s 合同未故意降速。

## 4. 36 分钟、轮换与恢复

最终源码完整通过 **36 分钟墙钟**，Node 测试 1 过/0 败，wrapper 实际 2163.658s；没有缩短 30 分钟绝对会话上限。所有入口文件 SHA256 与最终运行源码相同（报告/测试文件后补，不改变运行源码）。

- 合法预编码 1920×1080 JPEG，160×120 区域按 60 次/秒计划变化；接收 129592 个协议画面，计划 129601 次，逐矩形原 JPEG 字节校验 258103 次。协议变化率 59.99/s，不是物理显示 FPS；无 Chromium/原生 UI 在这个长跑里绘制。
- 3 次控制 open、4 次流订阅、78 次 keepalive；模拟流 WRITE_FAILED、自然 30 分钟轮换、32 分钟模拟宿主会话清理 1 次，仍绑原 node，最后键盘状态 202，主动关闭后会话为空。
- 输入样本 429，HTTP 提交延迟 P50/P95/P99=14.1/78.4/150.0ms，最大 309.0ms；全部 hostAck=false。最大协议帧间隙 615.7ms，带宽 4.22Mbps。
- HTTP 非成功状态原样为 `{"stream-409": 2}`；409 的可证明未发恢复还在 SDK/公开 API 短场景单独实跑，不能从一个重连计数猜出所有状态都发生了。
- `duringRollover=0` 只统计每 5 秒输入采样是否恰遇轮换窗口，不是实际轮换次数。原始进度在自然 30 分钟后、32 分钟模拟清理前已经出现第 2 次 control open；最终测试另断言会话 ID 已改变且 node 不变，不能仅凭计数猜轮换。
- **实际承载 Bridge/SDK 的测试 worker（PID 1978）在进程内自报** RSS 首采 68.9 MiB、末采 209.2 MiB、观测最大 209.2 MiB；30 分钟后范围 173.2–209.2 MiB，实际采样 37 次。运行段该 worker CPU user+sys 增量 406.60s；wrapper 子进程 CPU 总计 409.40s 含初始化。不是外层 Node 测试 runner 的内存，也不是真宿主。本轮 RSS 不是平线，有限时长不能证明永久无泄漏；增长原因仍须结合保留对象/分配器与真宿主再定位，更没有测原生/GPU 内存。

证据：[transport.tap（含实际 worker 的资源逐样本）](evidence/hd-release-final-36min/transport.tap)、[运行指纹/时间/退出码](evidence/hd-release-final-36min/result.json)。外部 process-tree 采样仅作辅助，不用于上述 RSS 结论。模拟清理不是 Windows OS 进程重启；服务进程 kill/restart 和真实宿主均未测。

早期 100×100 合成 JPEG 长跑也各有完整通过记录（有一次增强跑进程中断、无 TAP footer，明确 NOT COMPLETED）；其首帧只是协议首帧，初始夹具有结构 JPEG 头，不能称真实解码首帧。后续 HD 源使用有效 FFmpeg JPEG，分开留运行指纹，不拼接时长、不加速时钟凑 36 分钟。

资源采样修正：早期 HD wrapper 只采到 Node 测试 runner 父进程，约 33MiB 的平线**不能证明 Bridge/SDK 内存平稳**；修正为外部进程树后也未可靠看见实际 worker。因此保留旧数据但不使用它下内存结论，另将采样放进实际 HD 测试 worker，短验证后重新完整跑 36 分钟。上面最终 RSS 只来自进程内样本，不倒填、不改写旧日志。早期 100×100 记录的 process.memoryUsage 则确实来自测试 worker，但不拿其低分辨率曲线替代 HD 数据。

基线新增长负载试跑在约 23分40秒出现一次 **502 QFR_INPUT_UNKNOWN** 后失败，没有完成 36 分钟；短基线回归没有失败。这个不明输入结果没有重放，根因没有闭合，**不算本次某个修复已解决的证据**。原始记录 [baseline-36min-continuity.tap](evidence/baseline-36min-continuity.tap)。

## 5. 逐项场景结论与实际边界

| 要求/情形 | 实测结论 | 尚不能据此认定 |
| --- | --- | --- |
| 冷/热连接、首帧 | 模拟宿主+实际回环/Chromium，24/24 样本，表列分段 | Windows/Android 原生冷开、用户下载登录即控的整机体验未测 |
| 小幅移动、按键、滚轮、拖拽、窗口切换 | 每类 60 个带关联 JPEG 的样本；快照后台合成另有 20 对照；结果含较差尾部 | 没有真实采集器/编码器和窗口管理器，不知道现场小幅移动慢的唯一根因 |
| 静态/动态图像 | 重复 suppression、保持完整覆盖、1080p 字节重建/整屏动态均实跑 | 并非宿主实际视频播放或物理显示 FPS |
| 光标 | cmd88 的 21 种标准形状、隐藏状态、独立序列/代次、视频流 SDK 回调、真实 Chromium CSS 形状通过；不改画面像素 | 宿主位置为 null/hostPositionKnown=false；无自定义位图/热点；快照通道光标元数据及三端正式入口仍未装配，不称全通道完成 |
| rect-refs | SDK 顺序扩展后再交最新 recipe；真实 JPEG decode、像素检查、移走区域恢复、MCU 底边裁剪、坏 JPEG/缺块/旧序不画假完整 | 正式 Windows/Android/Web 的 QFV1 媒体端口没有因此接入 JPEG rect-refs |
| frameComplete/乱序/丢块 | 完整覆盖无需 quiet；源缺块、几何变化恢复；SDK 倒序重订阅；内核旧块不重新分配/发帧 | 不将损坏/缺像素放行为完整；未做真实网络设备丢包测量 |
| 背压、慢解码、恢复 | 仅一个最新待绘 recipe；持续写阻塞调采集请求；短 write(false) 不降速；排空后自动回请求 60，质量/缩放字节相同 | hostRateApplied=false；真 WAN 自适应未验收 |
| 断开、409、原设备恢复 | SDK/公开 API 强制断流、409 非派发证明、绝对期限前后、同设备重新 open、主动 close 后停止等测试通过；长跑另列 | 模拟会话清理不是真服务进程/Windows 进程重启；不重放未知输入 |
| Pro 询问/普通快照/到期/续费 | 桥/公开 API/SDK 合同与降级续费通过；新增按住键鼠跨降级/续费同会话，模拟传输只收到各一次显式 key-up/mouse-up | 实际 UI 询问框、三端原生通道和真授权装配仍未完成 |
| 输入/剪贴板/触控/重复/队列 | 相关桥协议、控制队列、原设备/作用域、一次提交、未确认查询和权限关闭回归通过；视频/快照都不靠回执超时暂停 | 模拟输入不是真 OS 键鼠、系统剪贴板和 Android 触摸；控制权仲裁 G6 未闭 |
| 宿主独立执行证明 | V2 模拟 injector/签发/验证，精确绑定、篡改/跨会话/重复拒绝；旧无签名声明明确失败；缺证明 SENT_UNCONFIRMED | 现网 verifier 未取、真实签发方/OS hook/密钥登记没接；不能称宿主已执行 |
| 损坏/不可用/失败重试 | 凭据 JSON/结构/加载后损坏/旧 writer/落盘失败保原件；缺 codec/worker 故障/坏 JPEG 诚实错误并可重试 | 单写者文件核对不是跨进程事务；G8 必须登记 |
| 付费 SDK 快照丢回包 | 既有实跑测试确认：只在用户显式设置 snapshotIntervalMs 后轮询；丢失可能已扣额度的响应会返回 QFR_SNAPSHOT_UNKNOWN，继续连接/输入不靠它门控 | 该付费轮询没有自动重试保证，不能宣称全通道无动作恢复已完成；缺可重取同一画面且不二次计费的持久幂等游标/查询合同，归 G3 的通道装配与恢复合同待父线确定 |
| 健康/年龄/回执门 | A02/03/08/09/10/11/16/17/18/19 的实际路径均有复现与正反测试；缺探针不拦截，真实权限/锁/关闭/设备代次仍检查 | 不能据此声称树外宿主、未装配的三端运行时、未知现网所有代码都已验收 |
| 多人各自会话/控制权 | 两个隔离 Bridge 的协议级状态隔离回归通过；没有引入全账号资源锁 | 同一电脑多个真实观看者和输入仲裁未实现验真；现有单例 Bridge 不能冒充 G6 已完成 |

## 6. 测试数、既有失败和夹具

| 实跑范围 | 通过 | 失败 | 跳过/未跑 | TODO |
| --- | ---: | ---: | ---: | ---: |
| Bridge 全部 *.test.cjs + poller.test.js | 302 | 0 | 0 | 0 |
| 公开 API/LEA 全部 *.test.cjs | 50 | 0 | 0 | 0 |
| SDK 全部 *.test.mjs + 真实 Chromium renderer | 44 | 0 | 0 | 0 |
| 已选 Web/Windows/Android JS/VM/契约回归 | 42 | 0 | 0 | 0 |
| 内核 workspace --no-default-features | 904 | 0 | 68 ignored | 框架无 TODO 计数，见未跑列 |
| 从 ignored 单独实际启用的 QUIC wallclock | 1 | 0 | 0 | 0 |
| **不同测试实际通过合计** | **1343** | **0** | **67 个不同 ignored 仍未跑** | 不包含硬件验收 |

按八项任务查已执行 Node 用例（只按 TAP 用例名称映射，**组间重叠，不相加**；原始标题和精确筛选式见 [TEST-COVERAGE.json](TEST-COVERAGE.json)）。这不是声称真实宿主或官方入口完成，独立长跑/性能样本另列。

| 任务 | 命中的已执行用例通过 | 失败 | 跳过 | TODO |
| --- | ---: | ---: | ---: | ---: |
| 1 分段计时合同与首帧 | 7 | 0 | 0 | 0 |
| 2 静态/小图/区域路径 | 30 | 0 | 0 | 0 |
| 3 光标/rect-refs/参考解码 | 23 | 0 | 0 | 0 |
| 4 完整性/乱序/背压/预算 | 30 | 0 | 0 | 0 |
| 5 长连/恢复/独立会话 | 42 | 0 | 0 | 0 |
| 6 独立回执与结果诚实 | 93 | 0 | 0 | 0 |
| 7 普通快照/通道/Pro | 60 | 0 | 0 | 0 |
| 8 已执行完整 Node 回归 | 438 | 0 | 0 | 0 |

基线短回归：Bridge 259、LEA 50、内核 903 通过，0 失败，Rust 68 ignored；基线长跑异常另列。没有运行完整 Flutter/APK/Electron 原生构建、真宿主 OS 注入、生产回归或所有历史外部夹具套件，不冒充通过。内核额外 120.94s 真实 UDP/QUIC 回环：72 churn、147 连接、73 会话开关、fd 15→最大15、RSS 19712→最大35960KiB；捕获/输入仍是 Mock。

夹具说明：测试用账号/密钥/服务账号/签名钥只在临时目录和进程里生成；Mock 网络不是生产连接。旧测试曾把 unsigned host:true 当成功，现在正例使用**测试专用随机 HMAC verifier**，并保留 unsigned 必拒的反例；这不装配生产 signer，也不证明 Win32 执行。重复静态图片的旧背压/FPS 测试改成确实变化的 JPEG，保留原场景，避免用空变化刷数字。

过程失败没有抹成基线产品问题：首次 Rust debug 构建磁盘耗尽/linker BusError，改用 compact 配置完整重跑；个别脚本缺 /usr/bin/time、旧夹具把签名时钟启动在 JPEG 编码前、SDK 关闭后未显式 connect、wheel 字段不对、测试 cleanup 在 HTTP 已关闭后又 close，均修正夹具后重跑。公开 API 初次 44/50 的 6 个失败来自旧年龄否决/无签名成功断言，按产品口径增加负例和真实测试签名再全跑，不是删失败来过关。HD 外部 PID 内存采样验证失败另列为测量夹具错误；不算功能问题，也不把它伪装成有效服务曲线。完整实跑数字和日志路径在 [TEST-RESULTS.json](TEST-RESULTS.json)。

## 7. 八项未闭与建议接口

| 编号 | 缺什么 / 状态 | 建议与负责方 |
| --- | --- | --- |
| G1 实测 | 真 Windows 宿主、Android/Windows 实机、真实浏览器用户、物理首帧/回显、窗口/系统剪贴板、OS 进程重启未测 | 测试负责人/父线提供受批准的测试设备与原始序列记录；继续分段计时，不把模拟当真人 |
| G2 材料/整合 | 生产字节未取；最终来源 760d0a4c（包含 53e877de）与候选 kvm.close 冲突，新增 Windows 修复未移入且须保留；文档引用的 native core 317d0f2 源对象/批准构建件未取得 | 父线按 SERVER-CHANGES 做三方；保留新来源取消 opening/关闭和原作业重试补丁，再跑整合回归。不是直接部署候选全文件 |
| G3 接线 | Windows/Android/Web 产品媒体口是 QFV1 完整 RGBA 和受信 composition；Android 合同明写 official app 无 binding，Web 的产品目录已有 QFV1 读取，不能沿用旧 iframe 注释认定当前入口。新 JPEG SDK renderer 没进三端正式端口，快照光标元数据也未装配；付费快照丢回包的可恢复幂等计费游标也未定 | 详见 [INTEGRATION-GAPS.md](INTEGRATION-GAPS.md)。运行时维护者批准 `ViewPort.present(recipe)->presentResult` 装配，绑定已有控制会话/设备/代次和视口变换；不伪造只读票为输入授权，不造入口；API/计费维护者确认 `frame(requestId,cursor)->same billed result` 与结果查询/持久去重合同，不重放未知扣额 |
| G4 设计 | cmd88 不含宿主 XY、自定义位图/热点；目前仅形状/隐藏可实做 | 宿主协议维护者提供 `CursorState(session,generation,display,seq,x,y,shape,hotspot,visible,scale)`，来源是实际 OS 光标；缺位置仍明确未知，不能靠本地坐标猜 |
| G5 设计/接线 | 真实执行 signer、OS 注入返回值、密钥登记/轮换和已部署 verifier 映射缺失 | 宿主/安全维护者批准 `verify(raw,expectedScope)->verified receipt`；签发只在真实 OS 注入完成后，带会话/代次/序号/载荷摘要/执行时间/结果。缺失继续未确认，不门控输入 |
| G6 设计/接线 | 同电脑多人独立资源与控制权仲裁尚无已批准运行时装配；单例桥和两个不同 Bridge 夹具不能替代 | 运行时维护者给出按逻辑会话隔离的 SessionBroker/InputPort（会话、代次、序号、控制权事件、资源销毁范围）；不按账号/IP/共享设备猜归属 |
| G7 实测/性能 | 现场 17.2/47.1fps 根因、真 WAN 自适应、hostRateApplied、原生/GPU 长内存、端到端尾延迟尚未闭合；HD 测试 worker RSS 有增长，不能称已证明无泄漏；基线 UNKNOWN 输入异常未归因 | 在真实采集/编码/桥/解码/显示各段加被动计时；保留原始样本，不能靠降质、刷静态帧或新判定门过关。父线复测现场和较差尾部 |
| G8 设计 | 凭据写前字节核对能拒绝已观察到的坏文件/旧 writer，仍不是多进程原子 CAS/锁 | 现有部署先核对单写者；存储维护者决定单写入服务或事务存储和迁移。不要宣称并发文件写已经完全解决，也不要因此挡正常连接 |

产品口径没有在本候选改写。G3/4/5/6/8 是设计/接线，G1/2/7 是材料/验证，均不是“已完成”。API 权限默认开放和用户逐项关闭/一键全开/即时生效继续由既有权限模块决定；没有拿取消权限开关换速度。账号/设备/密钥范围、有效 Pro 和真实授权撤销的检查保留。没有使用自填邮箱或 IP 推断归属，没有暴露真实邮箱。

## 8. 复测、部署、回滚与冻结件

复测入口（仅隔离工作树和临时依赖）：

```sh
node --test --test-reporter=tap --test-concurrency=1 server/assistbridge/tests/*.test.cjs server/assistbridge/tests/poller.test.js
node --test --test-reporter=tap --test-concurrency=1 server/ext/lea/test/*.test.cjs
node --test --test-reporter=tap --test-concurrency=1 integrations/qfremote-ai/tests/*.test.mjs integrations/qfremote-ai/tests/canvas-renderer.test.cjs
python3 ops/codex-video-deep-opt-20261231/reproduce-parents.py --worktree /absolute/NEW-worktree --evidence /absolute/NEW-evidence
python3 ops/codex-video-deep-opt-20261231/soak-hd.py --out /absolute/NEW-soak-evidence
```

完整复测口径和 A-B-A-B 命令见 [RUNBOOK.md](RUNBOOK.md)。证据自洽检查使用 `verify-delivery.py`，不另计产品测试数。

Cloud 测试使用 NODE_PATH 的任务临时依赖 `jpeg-js@0.4.4/ws@8.18.3/playwright@1.66.1/jsdom@29.1.1`，FFmpeg 和 `/usr/bin/chromium`；完整记录在 PROVENANCE.json。临时包不是生产服务依赖装配或 APK 构建证据。soak 脚本会返回 PID，须等 result.json 和 TAP footer 真正完成；PID/进度不算通过。

部署建议和回滚细节单独列在 SERVER-CHANGES.md，**等 Muse 批准再部署**。先三方对齐现网/来源/候选，保留现网视频/host-ack/降门补丁；仅选缺少的修复连同依赖闭包、worker 入口和锁定 codec。V2 和客户端正式接线须等真实授权/宿主材料。回滚只恢复已核验代码/依赖，不以旧凭据台账覆盖新发放/撤销状态。此任务没有合 main、部署或改生产开关。

冻结核对：[frozen-files-final.json](evidence/frozen-files-final.json)。license-core.js、正式版本/资产清单、Windows package、Android pubspec 和旧宿主发送文件的 SHA256 均与开工相同；没有修改 Apple 文件、下载清单或正式 UI。界面未新增配色，三端 UI 未装配不以假入口代替。

交付静态检查：源码与文档的 `git diff --check`（排除原始 evidence 目录）通过。原始 Node TAP 失败诊断和重建逆补丁带框架/补丁自带行尾空白，全目录检查会记录这些空白；为保留原始证据与 SHA256，不修剪日志或逆补丁。证据完整性、链接、运行指纹和文件清单另经 verify-delivery.py 核验通过。

正式验收 **0/8**，不能将候选测试通过写成 QFRemote 3.0 已发布。
