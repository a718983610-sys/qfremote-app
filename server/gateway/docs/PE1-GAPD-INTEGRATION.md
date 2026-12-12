# P29 × PE1 / P29 × GAP-D 集成接线说明（本线）

登记号：QFR-300-BATCH4-IMPLEMENTATION-AUTHORIZATION-20261207-001（§6.3、§6.4）
工作树：integration/p29；原型目录：server/gateway/

## 1. 两类适配器都保留

| 适配器 | 文件 | 状态 |
|---|---|---|
| SyntheticAdapter（合成） | src/synthetic-adapter.mjs | 保留未改。原测试 oracle、故障注入、合成设备验证的唯一对端。 |
| BridgeAdapter（真实） | src/bridge-adapter.mjs | 新增。实现 ADAPTER-CONTRACT 四方法（connect / isConnected / disconnect / execute），但 `qualified === false` 硬门控：任何真实连接／真实效果调用一律以 `REAL_ADAPTER_NOT_QUALIFIED`（503）拒绝，拒绝计数可查，真实效果数恒为 0。无网络、无 Bridge URL、无宿主访问能力。 |

不许删 synthetic-adapter.mjs 用真实适配器覆盖；真实适配器在取得实际健康、协议和原生控制资格前保持不可用于真实控制。

缺失资格（各须另行取得，本线不宣称）：
- Q-HEALTH：实际 Bridge 健康证据
- Q-PROTOCOL：实际 Bridge 协议一致性
- Q-NATIVE：原生控制资格（UIPI / UAC 安全桌面、真实提权、真实重启、恢复）

## 2. P29 × PE1 四态衔接

接线点：src/pe1-adapter.mjs（EntitlementGate）。

- 唯一权威是注入的 `authorize(ctx) => { decision, reason }`（PE1 接缝）。
- ALLOW 继续；DENY 明确拒绝；UNKNOWN 不签发新受保护操作；UNAVAILABLE 不默认允许，返回真实原因。
- 未接线 PE1 → UNAVAILABLE（PE1_NOT_WIRED）；authorize 抛错 → UNAVAILABLE；返回未知判定 → UNKNOWN。一律 fail-closed，无回退旧权威的旁路。
- 本模块永不读取合成夹具的本地布尔值 membershipAllowed / securityState——这两个字段只存在于合成凭证夹具与凭证库自身的 L1 校验，不构成权益权威。分离性由 tests/integration-p29.mjs 的 PE1-GATE-NEVER-READS-FIXTURE-BOOLEANS 验证。
- 真实 PE1 引擎尚未接线：当前任何受保护操作在无注入 authorize 时均为 UNAVAILABLE。接线真实 PE1 属另行取得资格的步骤。

## 3. P29 × GAP-D 因果链（前五层实际接线，第六层登记在外）

接线点：src/causal-chain.mjs（runControlChain），验证：tests/integration-p29.mjs。

| 层 | 本线做法 | 状态 |
|---|---|---|
| L1 有效 API 凭证 | 真实 CredentialRegistry.validate 代码路径，合成测试凭证 | 已接线（合成对端） |
| L2 PE1 四态 | 真实 EntitlementGate 判定 | 已接线（接缝，未接真实 PE1） |
| L3 任务／会话编排 | 真实 Gateway（会话、journal 幂等、审计）＋ SyntheticAdapter | 已接线（合成对端） |
| L4 BridgeAdapter 映射 | 仅探测资格：真实适配器拒绝，映射结果 BLOCKED_NOT_QUALIFIED，realEffects=0 | 已接线（负向守卫） |
| L5 共享健康权威 | sharedHealthStatus：无合格适配器时恒为 UNKNOWN / HEALTH_NOT_ESTABLISHED | 已接线（负向守卫） |
| L6 真实 Windows 效果 | 不属本线 | NOT_QUALIFIED，另行取得资格（Bridge staging / QFRLEA / 原生控制专项） |

严禁人为填写 HEALTHY、inputAvailable=true 或 EFFECT_VERIFIED 使测试变绿：链路报告中 L4/L5/L6 不含 HEALTHY，不含 inputAvailable 字段；真实效果一律 realEffectDispatched=false；合成效果明确标 synthetic=true。

## 4. 不在本轮开放范围的能力（继续保留前置义务）

真实生产 TLS、OAuth 或正式凭证发行、完整 MCP 兼容、跨进程事务、限流、资源配额、独立审计存储、实际安全桌面控制——均未开放。单进程 HMAC 日志不得宣传成绝对不可篡改审计（见 REPORT.md §4 原文）。

## 5. 默认未开放（IA-P09）

server/gateway/ 是孤立内部组件：无任何产品代码 import 它、无启动入口、无监听端口由产品打开。网关只在测试夹具内由测试代码实例化（127.0.0.1 临时端口，用完关闭）。证据见 P29-INTEGRATION-REPORT.md（产品树引用 grep）。

## 6. 依赖回退（MG-10，P29 一侧）

- PE1 失效／未接线 → 链路在 L2 以 ENTITLEMENT_UNAVAILABLE 拒绝，0 效果，0 会话。
- Gateway 失效／缺失 → GATEWAY_UNAVAILABLE，什么都不跑。
- BridgeAdapter 缺失 → L4 登记 REAL_ADAPTER_ABSENT，真实效果仍为 0。
- 整组回退：revert 本线三提交即回到基线 d0a08ed（回退演练证据见证据目录 raw/rollback-check/）。
- 禁止“PE1 拒绝就回退旧 ALLOW”的逐请求挑选；回退是整个运行模式切换，须另行授权。
