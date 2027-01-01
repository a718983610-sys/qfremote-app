# 隔离复测说明

这些命令只运行仓库夹具、回环服务和参考 Chromium canvas，不连接生产，不执行真实 OS 键鼠。结果不能替代 Windows/Android 实机、实际网页入口、真实宿主、真实 WAN 或同电脑多人验收。先读 REPORT.md 的测量边界和 SERVER-CHANGES.md 的已知冲突。

## 依赖和工作树

实测工具版本在 PROVENANCE.json；Node 24.22.3、FFmpeg 7.1.5、`/usr/bin/chromium` 156.0.8078.79。测试临时依赖是 jpeg-js 0.4.4、ws 8.18.3、playwright 1.66.1、jsdom 29.1.1。它们不是生产依赖装配或 APK 构建证据。

在自己的隔离目录设置以下变量，路径必须实际存在。不要覆盖已有证据目录，也不要在现有脏树中检出其他提交。

```sh
export QFR_AUDIT_REPO=/absolute/candidate-worktree
export QFR_AUDIT_BASE=/absolute/baseline-worktree
export QFR_AUDIT_OUT=/absolute/new-evidence
export NODE_PATH=/absolute/test-deps/node_modules
```

应用基线为 `b7a1293b572952941ecb17786415091c6a7329dc`，运行源码为 `a233b4785631a309b6893451b9507c74bebaa2fc`。从本候选建立隔离 baseline worktree，候选工作树仍保留报告附带的测量脚本。两边都使用同一候选参考 renderer，不能说是官方客户端旧版/新版 A/B。

## 功能回归及父版本红灯

在候选树执行，输出分别保存；只有命令退出 0 且 TAP footer 的 fail/cancelled 为 0 才算通过。

```sh
node --test --test-reporter=tap --test-concurrency=1 server/assistbridge/tests/*.test.cjs server/assistbridge/tests/poller.test.js
node --test --test-reporter=tap --test-concurrency=1 server/ext/lea/test/*.test.cjs
node --test --test-reporter=tap --test-concurrency=1 integrations/qfremote-ai/tests/*.test.mjs integrations/qfremote-ai/tests/canvas-renderer.test.cjs
python3 ops/codex-video-deep-opt-20261231/reproduce-parents.py --worktree /absolute/unused-reproduction-tree --evidence /absolute/new-parent-evidence
```

父版本脚本查找每件修复的实际父提交，把对应当前复现测试放进去，分别运行父版本和修复版本。它会实际改动指定的隔离 worktree，不能指向主工作树。可用 `--only batch-unconfirmed` 单测候选回归；原有问题与候选回归分别计数，不拿重复运行增加不同测试通过数。内核完整命令、环境和 ignored 处理在内核同名分支的 REPORT.md。

## 分段计时 A-B-A-B

先结束本任务其他压测；共享 Cloud 的外部负载仍无法消除。按以下顺序顺次执行，每次启动新的 Node 进程并保存 TAP。不要并跑 A/B，不把分段 P95 相加成端到端 P95。

```sh
QFR_TARGET_TREE="$QFR_AUDIT_BASE" QFR_BENCH_N=30 QFR_BENCH_OUT="$QFR_AUDIT_OUT/baseline-a.json" node --test ops/codex-video-deep-opt-20261231/bench-segments.cjs
QFR_TARGET_TREE="$QFR_AUDIT_REPO" QFR_BENCH_N=30 QFR_BENCH_OUT="$QFR_AUDIT_OUT/candidate-a.json" node --test ops/codex-video-deep-opt-20261231/bench-segments.cjs
QFR_TARGET_TREE="$QFR_AUDIT_BASE" QFR_BENCH_N=30 QFR_BENCH_OUT="$QFR_AUDIT_OUT/baseline-b.json" node --test ops/codex-video-deep-opt-20261231/bench-segments.cjs
QFR_TARGET_TREE="$QFR_AUDIT_REPO" QFR_BENCH_N=30 QFR_BENCH_OUT="$QFR_AUDIT_OUT/candidate-b.json" node --test ops/codex-video-deep-opt-20261231/bench-segments.cjs
```

每轮每类动作 30 样本，连接/热复用/首图/重连各 12 样本。合并同一指标的原始样本后排序，用 nearest-rank：索引 `ceil(N*p)-1`，p 为 0.50/0.95/0.99。不要平均两轮 P95。`sourceEncoderMs=null` 表示宿主实时编码未测；17ms 捕获排程是夹具设定。`inputToPresentedMs` 包含自动化传参和 rAF/canvas，既不是物理屏幕发光，也不是宿主执行回执。Tab/图案变化仅是模拟窗口切换。

参考 renderer 消融另执行 `bench-render.cjs`，使用 `QFR_BENCH_OUT` 保存原始 JSON；它比较参考实现的缓存开/关，不是现网官方客户端。快照合成对照执行 `bench-snapshot-input.cjs`。同步候选旧实现只可在额外隔离树应用 `evidence/reconstruct-sync-snapshot.patch` 复建，禁止部署该逆补丁。对照须保持相同 JPEG、质量、尺寸和调用间隔，并逐样本比较输出 SHA256。

## 1080p 传输与真实墙钟长跑

可用 `python3 ops/codex-video-deep-opt-20261231/measure-command.py --out /absolute/new-resources.json -- node --test ...` 包住单次命令，保存 Linux 子进程 CPU/墙钟和最大子进程高水位 RSS；包含离线 FFmpeg 初始化，不能称宿主 CPU 或各进程 RSS 之和。

HD 短测在各目标树分别执行；`QFR_SCENE=region` / `whole` 分别测区域/整屏变化。使用 60/s 预编码 FFmpeg JPEG，实际 SDK 重建并逐矩形比对字节，不包含实时采集编码或 UI 绘制。

```sh
QFR_HD_MS=10000 QFR_MOVE_MS=200 QFR_SCENE=region node --test --test-reporter=tap integrations/qfremote-ai/bench/hd-transport.cjs
QFR_HD_MS=10000 QFR_MOVE_MS=200 QFR_SCENE=whole node --test --test-reporter=tap integrations/qfremote-ai/bench/hd-transport.cjs
python3 ops/codex-video-deep-opt-20261231/soak-hd.py --out /absolute/new-hd-36min-evidence
```

soak 命令立即返回 PID；必须等 `result.json` 中 `exitCode=0`、`elapsedSeconds>=2160` 和完整成功 TAP footer。30 分钟会话上限使用真实墙钟，不改快时钟。途中模拟流失败、自然轮换、32 分钟模拟宿主会话清理，最后键盘仍返回 202、hostAck=false，主动关闭后没有会话。模拟清理不等于杀死并重启服务/Windows 进程。

资源以 `transport.tap` 最终 JSON 的 `resources` 为准：它由实际承载 Bridge/SDK 的 worker 在进程内采样，含 PID、RSS、heap、external、CPU。外部 `resources.jsonl` 在此 Cloud 可能只看到 Node runner，不能据其平线称桥无泄漏；共享页叠加也不是 PSS。有限 36 分钟即使测试通过，仍不能证明永久无泄漏。实际测得的 RSS 上升必须保留，不作“完全稳定”结论。

## 交付证据核验

```sh
python3 ops/codex-video-deep-opt-20261231/verify-delivery.py
```

该脚本核对运行源码/依赖/测量脚本指纹、TAP footer、父红修后绿、最终源码长跑、A-B-A-B 退出码、冻结字节和证据 SHA256。它验证已交付文件的自洽性，不重新执行产品测试，不联系生产，也不增加 1343 个不同测试的计数。
