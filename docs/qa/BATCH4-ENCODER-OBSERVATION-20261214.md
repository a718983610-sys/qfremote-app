# 第四批：画质遥测裁决（基线 02135558）

**部分实现。既有帧的真实编码头可读；被控端编码器运行参数回读和 L1/L2 闭环执行仍阻塞。**

- `windows/main.js` → `session-wiring.js` 采样 HTTP 往返，`qf-protocol.js` 没有编码器实例。服务端 `server/ext/quality-core.js` 只裁政策，`/quality/ack` 接收观看端确认。不得把收到、目标表或执行器接受升级为编码生效。
- `server/assistbridge/src/kvm.js` 发出的 JPEG q50 是请求。接收的是图块、屏幕尺寸等，没有同一决策的运行参数回读。该桥的会话也不是 `/license/api/session/probe` 的媒体会话，不能跨会话拼证。
- 已在原快照响应读取同一 JPEG 的 SOF0 尺寸、所引用的 DQT 表 DC 值和表指纹（按表号，含选择字节和每表 64 个系数）。只报告头部，不解码图像；不触发额外抓取、不另存帧。沿用原鉴权、代次和新鲜度；编码头缺失、过大、不支持、非完整或尺寸不符时 `X-Bridge-Frame-Parameters: unavailable`。原 `X-Bridge-Frame-Quality` 从硬编码 50 改为 `unknown`，无可反推的统一质量百分比。
- HTTP 探针忽略客户端提供的 `serverSignal`，Windows 不再代报。单一来源不能升级为 L2；连续三样本堆积仍可建议 L1。同一个响应里明确 `executionScope: policy-only`、`encoderApplied: null`。本地测试注入的独立队列仅用于验证 L2 核心决策。
- 解阻所需：受控端 MeshAgent 编码器实现或具备独立认证的运行状态接口；绑定实际媒体会话、设备、授权代次及决策、采样序号和时效。必须有实际帧率上限、分辨率、码率及编码格式的原始读数和发送队列实测。缺失、迟到、换绑或重配期间保持未知。此候选没有新增回执入口、控制动作或生产配置。
- 本地验证：`node --test server/assistbridge/tests/frame-parameters.test.cjs server/ext/test-quality-ack-deadline.js`、`node server/ext/test-a4-http.js`、`node windows/test/rc09-quality-test.js`、`node windows/test/rc-protocol-test.js`。使用仓库测试图、隔离 HTTP 和内存测试；不等于同头 CI 或真机。
