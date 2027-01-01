# 候选挑件顺序与依赖

基线为 b7a1293b；不整支合入 main，不以本表取代现网三方对齐。一个真问题一个修复提交，原始父版本红灯见 REPORT.md。共享模块有依赖，跳件或回滚应在隔离树重新执行对应测试；不能假设任意组合都无需处理依赖。

| 提交 | 类型/复现组 | 内容 |
| --- | --- | --- |
| `5d7d8d80ad26f94c61b2eec5c3f8021479ef83c6` | static | fix(video): suppress unchanged picture delivery without stopping transport |
| `a145c117761ab97a6524518f967b56619770ea57` | picture-input | fix(input): keep JPEG lock heuristics out of authorized control |
| `23ec2f06964860bd2c23a51ccc18f4427226ed0b` | static-idle | fix(video): retain complete static desktops across idle intervals |
| `03625c68ac1a97b3722da1a44c27a18a227f85da` | frame-order | fix(stream): resubscribe instead of painting regressing frame sequences |
| `7ce89df1af9572fd5addff85b0330df5ac336815` | structural | fix(snapshot): describe pixel coverage independently of quiet time |
| `931a8eafc2b5f9afc5224f27f9754b360d9aa9cc` | snapshot-compose | fix(snapshot): compose received tile coverage without forcing a host refresh |
| `735b05970e81f936ce5e341d72016dfcd6cacd39` | cursor | fix(cursor): forward host shape telemetry outside picture delivery |
| `3bdac509aa2faac93fb19cc9a7c28211cfa65d06` | 新增能力 | feat(receipt): bind versioned execution evidence to sequence and payload |
| `1f4b18b0c436275ae4643119714af71e5cc85bcd` | receipt-deadline | fix(input): keep receipt observation deadlines off the host execution path |
| `02de5af259c4979b4da606c4c4504baa2a4b11b9` | 新增能力 | feat(render): decode reusable JPEG recipes with a bounded latest-picture queue |
| `bef26a40d02365a00073db8dd5a88b3f810079a8` | snapshot-age | fix(snapshot): expose observation age without refusing complete pixels |
| `5b50878229f1d326ad4a7bd698af06f8f0909540` | held-input | fix(input): keep held keys and drags independent of missing receipts |
| `bed34886c4d20e7f793f4640a59b4272e76a0a01` | queue | fix(input): leave queued action expiry to explicit caller settings |
| `1c2a51c50a428bf3a885da60768b6ba1ffb81d16` | verified-execution | fix(receipt): require bound independent verification before confirming host execution |
| `08ed6a7dbcdef41d48361d0694fbd5fb60da0010` | 测试/测量 | test(video): instrument segmented latency, rendering and wall-clock continuity |
| `726861576a9cffd44330831ff331c7daaeb20936` | backpressure-pacing | fix(video): pace persistent write pressure and restore the requested rate |
| `616640077e5061978442784209ec3a4da953a910` | credential-state | fix(state): retain corrupt or externally changed credential files |
| `b8d78422300e07c397e88bef94e4ae8dba361a5f` | credential-commit | fix(state): report failed credential commits and roll back memory |
| `1703621ab2fe071ee9f79bad7d2bfc272858db09` | 测试/测量 | test(video): expand protocol vectors and preserve reproducible audit evidence |
| `48a16d078b072ce0df2331024633bbd7b7171f4b` | observe-age | fix(snapshot): retain quiet desktops in the legacy observation stream |
| `959ffe48d21c7caf8bb281ddff4412c319d19287` | legacy-health | fix(connect): keep legacy health telemetry out of dispatch and lifecycle |
| `0a3d21b53349f75edeeed811ed666c99aa19f616` | authority-age | fix(video): keep signed authority age diagnostic without bypassing permissions |
| `f87a27e56a76c062c786f49126d03e10a549a8bc` | websocket-observation | fix(transport): observe missing pongs without closing writable sockets |
| `e4fe700d72a5ffc7c37a6a5faff806bd8ee1779d` | 测试/测量 | test(video): exercise host restart and extend parent-version reproductions |

| `a233b4785631a309b6893451b9507c74bebaa2fc` | 候选回归 R01 | fix(input): keep batch execution evidence honest without delaying writes |

交付末尾再有一件报告、原始证据、补充回归和采样脚本提交，最终完整头见远端候选 ref 与交付消息。

建议按以下依赖组检查：

- 快照组：覆盖/序号语义、静态桌面保留、结构完整性、合成器及 worker/codec、年龄展示和旧观看入口。合成器必须带 snapshot-worker.js 及锁定依赖；保留真实像素缺块/几何和输入权限检查。
- 输入组：小 JPEG 启发式、观察 deadline、缺证明不松键、队列用户时限、独立 verifier，以及 R01 批次 HTTP 202/聚合证据/不等待观察后派发。R01 依赖缺回执不拦截语义；回滚该组时必须同时核对批次不能恢复假成功。后续复现测试依赖相应共享辅助模块；不要只更新测试期望而漏掉实现。
- 持久化组：凭据原始字节核对在前，落盘失败回滚在后；同时核对单写者，不能只移内存成功分支。
- 采集节奏组：pacer 与流 handler 一起选择；只影响请求采帧间隔，不改现网编码质量/缩放字节。
- 两份 fast-lane-gate.js 必须同版；桥 WebSocket 和 API 服务通道的 Pong 诊断一起核对。
- V2 receipt 和参考 renderer 是新增能力，不是已装配真实宿主/三端入口。缺批准的 signer/verifier/runtime 时保持未确认或不可用，不复制测试签发器进生产。

独立内核 C01 为 3ccd848c684fe3523f98aa85397d5bf318b205c5；只在父线批准的实际内核源/ABI 上逐件移植。

仓库来源 53e877de 的 close() / _closeOnce() 和取消 opening、双传输回收必须保留；kvm 光标订阅清理合入 _closeOnce()。同时保留 5243e96a 原作业重试/批次全步骤预验证。此处没有运行这些来源补丁与候选合成后的回归，不能称已整合通过。

最终来源已到 760d0a4c103b51f4e91c1e6b2808ea5b9459c461，包含上述 53e877de/5243e96a 及随后 5 件 Windows 修复。没有整支移入；其服务安装、注册/设备结果、开机设置/明确退出选择及 package/安装件更新必须由父线保留。本候选未修改这些文件；不能用本候选旧树覆盖来源更新。最终仓库三方仍只在 kvm.close 有文本冲突，未称合成树回归通过。
