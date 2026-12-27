# 视频流余项修复、原始清单对账与验收缺口（2026-12-27）

结论：**本批交付的是 QFRemote App 仓的三项视频流/快照流修复与本地验证，不是 122 项修复结案，也不是七件硬验收通过。** 未合并 main、未生产部署、未发版。44 项防护/许可冻结声明及主题、通道、苹果、官网口径均未改动。

## 1. 分支、基线和独立提交

- 远端新分支：`fix/qfr-video-remainder-20261227`，只向 `qfremote-app` 提交。
- 基点：`feat/qfr30-formal-eight-20261225` 的 `c0dcb56297331b1d41fb9d1654ee4a41145db2ec`（树 `a93e4cef41697c85a387b46c022683ed02c67142`）。
- 推送代码三提交后的远端头：`49c8bbaee1ae063115c831105403eaabea238b72`（其后另有一个只追加本报告、台账、证据的文档提交；最终分支头以 GitHub ref 读回为准）。Git Data API 发布的三个代码 commit SHA 与本机一致。
- V01–V03 是**任务三新发现的视频/快照流问题编号**，不是原 132 项中的编号，也不计作任何原清单项已结案。

| 提交 | 树 | 内容 |
|---|---|---|
| `4c3996d0fc680db2f2f4fde9b6119911584b2683` | `7bc0b3fc2ec1fe6b33e7ec0a21d8add70c897456` | V01 连续帧真正受 `fastStreamMaxFps` 限制，交付 FPS 按本流帧数计量 |
| `00b12ce41a5d5763e4f2e895fc50b638ba7dbab9` | `bc0210aff5d201432c1fa1bddad0d75a997c0a1a` | V02 首帧硬期限，从 `/fast/open` 成功起算 1 秒，迟到 GET 不重置 |
| `49c8bbaee1ae063115c831105403eaabea238b72` | `fb61f5df7a49e9c2e672709fd3b8371062d48338` | V03 不可读 JPEG 不再在 `size` 判空前抛 TypeError，清旧图并返回 `FRAME_UNREADABLE` |

只改 6 个文件：`server/assistbridge/src/ai-fast-routes.js`、`server/assistbridge/src/frame-plane.js`，以及 `server/assistbridge/tests/` 下 `fast-resume-stale-stream.test.cjs`、`frame-plane.test.cjs`、`bridge-fix-20261225.test.cjs`、`fast-isolation-20261225.test.cjs`。随后仅追加本报告、台账和 `evidence/video-remainder-20261227/`；不回退已有成果，不夹带原先工作树已存在的 `first-device-help-browser.test.cjs` 改动（该文件内容与哈希在切换分支前后保持不变）。

## 2. 三项修复与依据

### V01 帧率上限

**缺陷**：原 `ai-fast-routes.js` 的节流条件为 `sinceLast < (1000/maxFps)-0.5 && frame.seq !== sentSeq+1`。所有连续序号帧恰好享受豁免，合法的突发新关键帧绕过上限。只读审计探针一次同步喂入 200 帧、上限 20 fps，实测写出 38 帧、`deliveredFps=6403.93`、间隔均值 0.156 ms。原 600 秒 soak 按 139 ms/100 ms 低速率喂帧，未覆盖此路径。

**修复**：所有帧统一受节流窗口约束；超窗口的新帧跳过，不排队不追赶，最新帧获胜。`deliveredFps` 改用本流交付帧数，`m.streamDeliveredFrames` 在新流开始时清零并在首帧/后续帧正确计数，避免断流恢复后把上一流的 `frameCount` 累加进当前跨度。位置：`ai-fast-routes.js:224-227,630,702,723-740`。

**回归**：新用例在首帧后同一 tick 连续喂 199 个连续序号的新完整帧，断言仅交付首帧、`pacedSkips` 增加 199、窗口后的下一帧交付，且报告 FPS 在 `(0,20]`。`fast-isolation` 增加恢复后仅 1 帧时 `deliveredFps=null` 的防串流计量断言。

**旧测试调整（未放宽断言）**：原用例同步灌 174/3 帧并断言每一帧都交付，实际依赖了被修的豁免。改为按配置的 60 fps 可容纳节拍喂入，并在 1 秒签名新鲜度窗口内刷新真实发布器侧车；背压用例在窗口后重试一次写阻塞；节流断言仍要求全部 174 帧按原节拍送达。未删减原断言语义。

### V02 首帧期限

**缺陷**：原流每 500 ms 请求关键帧/刷新但无截止；只读探针 `/fast/open` 后无帧，1250 ms 仍 `active=true`、`firstFrameMs.samples=0`、`refreshes=3`、`ends={}`，无限挂起，未实现“首帧 ≤1 秒”约束。

**修复**：成功 `/fast/open` 记录 `fastOpenedAtMono`；RESUME 重开也从该次成功恢复重新计时。流 HTTP GET 时以 `fastOpenedAtMono+1000 ms` 为期限，定时到期或迟到的首帧在 `emit` 前已达到期限，均结束 `FIRST_FRAME_TIMEOUT`；正常首帧取消定时器。结束时退订、清计时器/背压定时器、写 `end`、释放按住的键和指针（`fastSession.disconnect()` 既有行为）、`fastOpened=false`、`fastLaneResumable=true`，并计入 `unexpectedEnds`。位置：`ai-fast-routes.js:190,565,614,630-650,694-696,722,768-772`。

**回归**：新用例 open 后故意等 300 ms 才发 GET，客户端从 GET 起仍在 <800 ms 内收到 `FIRST_FRAME_TIMEOUT`，证明计时从 open 而非迟到 GET 起算；断言 `streamEnds.FIRST_FRAME_TIMEOUT=1`、`fastStreamEnd=null`、可恢复标记。正常首帧路径由 12 项 field-fixes、19 项 watchdog 及 600 秒 soak 覆盖。这个错误码/期限是本批合同实现；它是本地超时约束，不是东京或真机 1 秒成绩。

### V03 损坏 JPEG

**缺陷**：`frame-plane.ingest` 先取 `size=role.size`，在判 `!size` 之前读取 `size.width/height`；无 SOF 的 JPEG 返回 null 时抛 `TypeError`，被路由 hook 的 `try/catch` 吞掉，旧图仍留作当前。

**修复**：先验证解析尺寸和整数非负坐标，缺失时 `invalidate('FRAME_UNREADABLE')` 并返回 `FRAME_UNREADABLE`。回归先喂有效关键帧再用 `FF D8 FF D9`，断言失败码且 `latest().ok=false`。位置：`frame-plane.js:119-127`。未放宽原有 1920×1088 MCU 补齐规则、短帧/窄条/旧帧/几何变化拒绝路径。

## 3. 本地实测（来自本批最终树）

原始日志在 [`evidence/video-remainder-20261227/`](../../evidence/video-remainder-20261227/)，同目录 `SHA256SUMS.txt` 可核对。

- Node `v22.14.0`；测试用 `jpeg-js@0.4.4` 是已有本地 test-only 依赖，走 `NODE_PATH`，不改产品依赖。
- 6 个定向文件：`fast-resume-stale-stream` **4/4**、`frame-plane` **16/16**、`bridge-fix-20261225` **10/10**、`fast-isolation-20261225` **6/6**、`video-field-fixes-20261226` **12/12**、`video-watchdog` **19/19**；合计 **67/67 pass，0 fail**。
- 本机完整桥套件逐文件跑：26 个文件中 21 个 exit 0，合计 **151/151** 通过；另 5 个非零：`frame-stream`、`video-negative`、`video-service` 在 Node 22 报事件循环已结束但 Promise 未决（未计入通过；这三个是桥既有事件循环用例，不是本批新增），`host-receipt-install` 1 个和 `token-migrate-three` 2 个断言失败（Windows CLI 子进程/平台性旧问题）。**不能写本机全套全绿**；同提交 Node 24 CI 的独立结果见下节。
- **600 秒本地 loopback 夹具 soak（最终 V01–V03 代码）**：`continuousMs=600009.6867`、`frames=4220`、`deliveredFps=7.03`、单帧均值 400435 B、总 1,689,834,593 B；间隔 mean 142.293 / p95 154.44 / max 165.152 ms、jitter 4.686 ms；`pacedSkips=0`、`backpressureResets=0`、`unexpectedEnds=0`、`authorityDrops=0`、`viewerTouches=548`；输出 `actualHost=false,nativeVideo=false`。与 20:00 前序 4300 帧/7.17fps 同量级；这是合成 JPEG 服务路径，不是东京设备成绩。
- **开会话本地 loopback 基准**（`tools/qfr-cohort/bridge-open-1088-bench.cjs`，逻辑屏 1920×1080、JPEG SOF 1920×1088、5 次）：假 MC 0 ms 延迟中位 **658.56 ms**（max 677.21），各次 200、`openTimings.stage=live`；authcookie/nodes 各 100 ms 时中位 **752.63 ms**（max 755.77），每次仍 200/live；`firstFrameMs` 分段（connect 到可验证整帧）中位约 512/513 ms。**仅是本地假 MC；脚本的 `frameComplete` 字段不是响应的布尔结论（未提供为 null），以 `openTimings.stage=live` 和原始耗时为准。** 未进行东京路径、真实宿主或物理设备首帧/帧率验收。

### 同提交 CI

已通过 GitHub Actions `workflow_dispatch` 对 `fix/qfr-video-remainder-20261227` 的 `49c8bbae…` 触发仓库既有只读工作流 `qfr30-branch-node-tests.yml`。运行：[52110828376](https://github.com/a718983610-sys/qfremote-app/actions/runs/52110828376)，`event=workflow_dispatch`、`head_sha=49c8bbaee1ae063115c831105403eaabea238b72`，API 实读 **completed / success**（开始 12:47:58Z、完成 12:58:19Z）；全部步骤（含 10 分钟 soak、上传日志）成功。

- Ubuntu 24.04 / Node 24，同一提交：桥 + 产品会话套件 **240 tests / 240 pass / 0 fail / 0 skipped**；现场快照及流几何测试 **16/16 pass**；合成持续流 soak **1/1 pass**：`continuousMs=600000.874`、`frames=4304`、`deliveredFps=7.17`、`avgFrameBytes=400435`、`pacedSkips=0`、`unexpectedEnds=0`、`authorityDrops=0`，首帧指标 mean 2.834 ms（流已订阅时首个新合成帧的服务内计时，不是端到端开会话）。这是 Node24 CI 结果，与上文本机 Node22 的 151 项/5 个非零文件分开列，未将本机失败抹成全绿。
- 原始工件 `qfr30-node-tests-49c8bbaee1ae063115c831105403eaabea238b72`（artifact id `17976909061`，13,661 B）已下载解包，`node-tests.log`、`field-fixes.log`、`soak.log` 与 `summary.json`、`run-observation.json` 存在 [`evidence/video-remainder-20261227/ci-run-52110828376/`](../../evidence/video-remainder-20261227/ci-run-52110828376/)。工件是 7 天保留的测试日志，不是生产验收证据。

## 4. 两份原始 TXT：已下载核字节，原样不提交入公开仓

用户指定的两个原件经无头 Chromium 下载完成，落在工作区根目录，UTF-8 可读；原件正文未改、未重命名：

| 原件 | 字节数 | SHA-256 |
|---|---:|---|
| `QFRemote-App-5f16ff3.txt` | 146658 | `d3b521d99fd24808b46b541066befc9c6680ba787916ea0944eff79c37ad2b01` |
| `QFCore-f429bf9.txt` | 26405 | `a740622936293b42ad0afc4a4c1b2ea48a236d9f7eeba2c8049f0be185996267` |

**App 原件口径**：923 行，132 个标题，编号唯一无重复：D01–D10(10)、S01–S12(12)、W01–W36(36)、A01–A27(27)、B01–B26(26)、C01–C10(10)、R01–R11(11)。GitHub PR #21（open 草稿）正文列 D01、R01、W01、B01、A01、W02、D06、R02、R04、R03 共 10 项，按用户口径“已交草稿”，本批未把它们计为已独立复核或已合入；台账这 10 行标为“已交PR21草稿，待复核，本分支未结案”，**其余 122 项逐行标为未处理，本批没有一个原清单编号完成结案**。逐项台账：[`app-repair-ledger-20261227.csv`](../../evidence/video-remainder-20261227/app-repair-ledger-20261227.csv)（含每行原文标题、优先级、证据类型、是否 PR21 覆盖）。

**QFCore 原件口径**：240 行，实际只有 **24 个编号**：K01–K10（10，当前修复/补证）和 M01–M14（14，迁移前开发/验收），并非“33 项修复”。原件第 7 行“33 个跟踪文件”是 main@f429bf9 的跟踪文件数。真实远端 <https://github.com/a718983610-sys/qfcore/pull/18> 是 open 草稿，基 `f429bf9f…`、头 `507b2cbde…`，正文报称 K01–K10；M01–M14 仍是未实施开发任务。**不能把 33 个跟踪文件写成 33 项已交，也不能把 PR #18 说成已合入。** 台账：[`qfcore-repair-ledger-20261227.csv`](../../evidence/video-remainder-20261227/qfcore-repair-ledger-20261227.csv)。未改 qfcore 源；父仓无其 gitlink/子模块，本轮只读核对远端 PR 文件清单与本地 `_qfcore-local` 检出，未把两仓混交。

## 5. 七件硬验收：实测进展与缺口（不冒充通过）

以下“已有证据”多为前序本地/真实系统探针，不冒充本批同提交复跑，也不抵正式闭环。当前环境复核：`adb devices -l` 无设备（此前只读探测曾短暂列出声明 SM-N9760/AOSP 的设备，随后 offline，未装包未跑矩阵）；本机 CurrentUser/LocalMachine My 代码签名证书均为 0；无 `tokyo-ssh.sh`、无 `.ssh` 私钥/配置；无经批准的生产只读运维通道。

| # | 硬验收 | 本轮能落实的证据/推进 | 仍缺，不能算通过 |
|---|---|---|---|
| 1 | 安卓同版包真机矩阵（同 payload 原生固定签名） | 已存在 `3.0` head `40e85268…` 的 CI 正式签名 APK/证书摘要与 `apksigner` 复核记录（artifact SHA-256 `7cb5fae1…`，证书 `a3fde275…`）；本轮核实文件存在、可访问设备掉线。 | 该旧签名 APK 文档明确用 `qfr.legacy.mesh.v1` Mesh 候选，不等于原生固定签名新 payload；未编译/签名本分支新包；无稳定真机、多 ROM/账号/到期矩阵、安装/升级/撤权实测。 |
| 2 | Windows 同版安装器装、升、卸、回滚 | 前序 15/15 是更新/卸载逻辑夹具与真实本地旧测试，证明范围有限。 | 无 Windows 受信代码签名证书；无同版已签 NSIS 正式安装器可用于全新安装→升级→卸载残留/设置保留→升级失败回滚实机验证；未以未签名 EXE/逻辑测试抵验收。 |
| 3 | 陌生人从零注册、安装、绑机、远控全链 | 前序隔离 account-selfservice、user-journey 和数据保护测试通过。 | 无全新真实普通账号、正式签名安装包、真实绑机/远端宿主；没有生产链路执行，不可能声称新用户闭环。 |
| 4 | 宿主真实独立回执 | 前序真实 Win32 鼠标投递与临时 P-256 测试钥匙签回执、WinForms 观察事件；本批没有把任何测试夹具当宿主 ACK。 | 缺生产同版 MeshAgent/新内核宿主发送端与生产公钥/独立回执、键盘及隐私锁/静音物理回读、真实设备 ACK；`actualHost:false`/夹具函数仍不计。 |
| 5 | 反馈真实同编号 Inbox | 前序 `feedback-http.test.cjs` 4/4 的凭据启动器同编号路径，与 NTFS ACL 负测、同号错配失败关闭。 | 无真实 Gmail 授权/应用专用密码和当天新 UUID 提交后实际邮箱收到同编号邮件；本地测试不能代替真实到信。 |
| 6 | 注销 15 天真实到期 | 前序 account-selfservice 120/120 为隔离状态机/边界断言；15 天期限口径在代码/测试。 | 未等过真实 15 个自然日，生产执行开关/执行器未获授权，未做真实到期前登录取消/到期执行及残留清理；不能把改时钟或夹具当真实到期。 |
| 7 | 漂移 34/295 现网原件对齐 | 前序公开面只读采样：live release 仍 2.4.4，7/7 公开页与候选不同；本批没有改台账/pin 或声称对齐。 | 用户口径 34/295 与此前 33/295 不一致，无新件/逐项 live 原件；无东京私有目录/SSH 只读通道、无法取得 34 项清单原件或逐文件哈希；未对齐、未部署、未创建生产回滚点。 |

**部署缺口的含义**：用户已授权经核验的内核/视频快照改动直接部署东京，但本环境没有可用 SSH/生产只读通道，也没有已批准的发布凭据，故本批**没有接触生产、没有部署**。代码回滚基点是 `c0dcb562…`（新分支可整支丢弃）；没有声称已建立东京现场回滚快照。需要能登录东京的受权通道或运维代为按此提交部署，部署后仍要在东京实测连接/首帧/残留会话/帧率并另留原件。

## 6. 不动项核对

本批 commits 相对基点的改动只上述 6 个 AssistBridge 文件；没有修改主题 token/颜色（黑白灰、Pro 黑金、无蓝），没有改 `/fast/open` 选择策略（有效 Pro 未选仍询问；普通/Pro 过期/撤销直接快照，不换钥匙）——`video-field-fixes-20261226` 12/12 覆盖通道矩阵。没有改苹果 3.0.1 口径、没有复活 17 图位，也没有改许可证、权限默认、冻结 pin/台账/44 项声明。没有原件逐一 44 项基线包，本批只能证明未修改相关跟踪文件，不能替权方签认完整 44 项。

## 7. 下一步（需要人来解锁，不是再写本地通过）

1. 按 132 号台账继续原清单：下一步可先做 D02 起的单项独立分支/提交；每条必须带复现、修复和回归证据，不能将本 V01–V03 计入 122。
2. 七件验收分别要：稳定真机+新原生固定签名同 payload 包；Windows 受信签名和可安装同版件；真实测试账号/受控宿主；生产同版宿主独立回执；真实 Gmail 收件；受控 15 天与执行授权；东京私有面只读权限和 34/295 原件。
3. 部署须由拥有东京通道的一侧在本分支 CI/审阅确认后执行，并保留生产备份/回滚点；本报告不声称已做。
