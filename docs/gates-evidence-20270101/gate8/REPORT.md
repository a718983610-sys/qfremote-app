# 第八门 QFCore 内核施工 2027-01-01

站长批准原文：「我同意 Muse 检出、构建并运行 QFCore PR19 候选代码（提交 1be20e37），在独立候选分支修复 agent 自动重连、验证 H.264 并隔离联调复跑，不合 main、不切生产。」

正式仍 0/8、不自签。未合 main、未切生产、未碰站长电脑。控机未用（内置/桥均未用，无需切回）；东京走 SSH 隔离目录。无注入样本（evidence/injection-samples/ 为空）。

## 分支与提交

- 独立候选分支 `candidate/gate8-qfcore-20270101`，基线 PR19 `1be20e378a2dfbb79a832ad05161ded79e91e291`，新提交 `3292830b5a2bdcb9e900976242ddea24d4c075b7`，已推远端。
- 改动 3 件：`crates/qfcore-agent/src/agent.rs`、`crates/qfcore-controller/src/h264_decode.rs`、新增 `crates/qfcore-e2e/tests/agent_server_restart.rs`。

## 1. server 重启 agent 自动重连（已修）

根因：`run_client` 只连一次；控制通道关闭后 `run_session` 返回，进程直接退出。且即使外层重试，`Agent::register()` 只接受 `Idle`，第二次注册会被「already registered」拒。

修复：
- `run_client` 改长驻重连循环：连接丢失/控制通道关闭后指数退避（1s→2s→…→30s 封顶，可配置 `reconnect_initial_delay/reconnect_max_delay`）重新注册；已注册过的会话退避重置回初始值。
- 新增 `Agent::prepare_for_reconnect()`：活会话走同一清理账本放弃，清理欠账未完拒绝重注册并重试；授权、输入门、流、选择、文件会话上下文不带入下一次注册，状态回 `Idle`。
- 终端协议违规（protocol violation / INCOMPATIBLE_VERSION）与非传输错误不重试、直接返回，避免对不兼容对端死循环。

证据：
- 新增端到端测试 `agent_reregisters_after_server_restart`：真 QUIC loopback，整台 server 关闭再同址同 state-file 重启，要求同一 agent 任务不死、自动回 online、新 controller 会话出帧。本地沙箱禁 UDP 发送（实测 Operation not permitted），本地标 NOT_RUN 不冒充；CI 真跑通过（见下）。
- CI run `53076441657`（workflow_dispatch，候选分支）全绿：Linux fmt+clippy+test（含 UDP/QUIC，日志确认 `agent_reregisters_after_server_restart ... ok`）、Windows build+test（含 UDP/QUIC）、Linux Release、macOS compile、simulator、layout、gitleaks 全部 success。
- 本地 `cargo test --workspace --locked` 全过（EXIT=0）；clippy agent/controller/e2e all-targets -D warnings 过；fmt 过。

## 2. H.264 验证（软件通，硬件无设备，顺手修一真缺陷）

- 本机 ffmpeg 9.1 带 libx264：`h264_production` 生产链测试过（agent 编码→controller 解码往返）；`desktop_media` 例 1920×1080 90 帧 encode+decode 全验：encoded_bytes=41417，encode 稳态约 41.8 fps、decode 约 41.3 fps（合成图案，非真桌面、非硬件）。
- 硬件编码：本机无可用硬件设备，探针如实拒绝，不冒充；东京隔离机无 ffmpeg，agent 日志明示 h264-hardware/h264-software 均 ENCODER_UNAVAILABLE、降级 diff-rle（degraded=true）。东京要 H.264 须装 ffmpeg，未擅自装系统包。
- 真缺陷修复：ffmpeg 9.1 已移除 `-vsync`，controller 兼容解码路径直接断（workspace 测试实测失败 `Unrecognized option 'vsync'`）。改先试 `-fps_mode passthrough`，仅当 ffmpeg 明说选项不识别才回退 `-vsync 0`，真解码失败不重试。修复后该测试与全 workspace 过。

## 3. 东京隔离联调复跑（真跑通）

- 新 release 二进制上传隔离目录 `bin-gate8/`，三件 SHA256 本地/东京一致（agent `fd2665af…`、server `1aef33da…`、controller `8b00cb30…`）；旧二进制整目录备份 `bin-prev-20270101/`，回滚可用。
- 隔离实例换新版（同参数、同 state、只绑 127.0.0.1:19443，现网未动）：list-devices online，connect 5 帧 gaps=0。
- 只杀 server、agent 不动：agent 进程存活；server 同参重启后约 22 秒 agent 自动回 online（QUIC idle 超时 15s 设计值 X-12 决定检测速度，未擅改），agent PID 前后不变，日志 `server connection closed; reconnecting in 1s`；重启后 connect 5 帧 gaps=0。
- 隔离实例现以新版保持运行（server/agent PID 见 state/*.pid），供继续联调；停用跑 rollback.sh，退旧版用 bin-prev-20270101 覆盖 bin 后重启隔离进程。

## 残余（如实）

- 正式验收仍 0/8：单包安装、真 Windows/Android、真桌面采集/键鼠回执、3.0 客户端真连、公网/NAT/弱网、长时、大文件中断、升级回退均未验，mock+loopback 不代表正式过门。
- H.264 硬件编码无设备未验；东京无 ffmpeg 仍 diff-rle。
- 自动重连上线约 22 秒（idle 检测 15s 设计值）；要更快须改 X-12 口径，另行裁决。
- 未合 main、未切生产；合入与生产切换待签认。
