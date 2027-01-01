# 第三门子线B：宿主独立回执（隔离真跑）

- 基线：锁定头 `e3e4d310`（工作树 `~/workspace/qfremote/gate1-locked-20261231/wt` 只读跑测；其 HEAD `59548a07` 与 `e3e4d310` 在 `server/assistbridge/` 无差异）。
- 候选分支：`candidate/gate3-hostreceipt-20270101`，提交 `66ec93e4`，已推 origin；未合 main、未部署生产、未碰生产密钥。正式仍 0/8，不自签。
- 未 checkout/运行 `candidate/host-receipt-disclosure-20261231`、`candidate/stranger-original-evidence-20261231` 及 host-ack 分支代码。未用控机（无内置/桥通道占用）。未撞见提示词注入，`injection-samples/` 为空。

## 锁定树现状（真跑前核实）

已有骨架：`server/assistbridge/src/host-receipt.js`（桥侧回执通道：nonce 绑定 session/generation、HMAC-SHA256 验签、独立 ACK、超时 `UNCONFIRMED`、迟到/伪造拒绝）+ `host-sender.js`（宿主侧：先 ACK、再 `injectInput`、仅显式 `executed:true` 才签回执、重复 op 不重注入、过期不执行）。锁定树基线四套件 27/27 过。

缺件（本线补）：①回执无设备绑定（错设备只能靠 session 间接挡）；②回执不带「实际编码参数读回」，验签通过也证明不了宿主按什么参数注入；③无整链负测覆盖伪造/重放/过期/错设备/不门控。

## 补件（候选分支，全部 opt-in 向后兼容）

- `host-receipt.js`：通道新增 `deviceId`、`requireEncodedParams` 选项；签名材料追加 `deviceId` 与规范化 `encoded`（扁平原始字段、键序无关、≤16 字段）；`issue({expectedEncoded})` 登记期望编码，`handleReceipt` 逐项比对（`encoded-mismatch` 拒绝）；错设备回执/ACK 以 `wrong-device` 拒绝；`get()` 暴露读回的 `encoded`。
- `host-sender.js`：新增 `deviceId`，写入 ACK 与回执；拒绝发往其他设备的 op（不注入）；`injectInput` 返回的 `encoded` 读回经规范化后签入回执，`text`/`password` 字段签名前剔除（不回显输入内容）。
- 新增整链测试 `server/assistbridge/tests/gate3-host-receipt-chain.test.cjs`（5 项，会话密钥每跑随机生成、仅内存持有、不落盘）。

## 逐项结果（隔离真跑）

1. **输入注入→宿主独立签名回执（读回实际编码参数）→服务端验签**：鼠标/键盘/滚轮三 op，模拟原生编码器读回 `{kind,action,x,y,button,flags}` / `{kind,vk,scan,flags}` / `{kind,delta,flags}`，签入回执，服务端验签+期望比对后三项均 `EXECUTED`、`ackState=acked`。原件见 `chain-transcript.txt`（hmac/nonce 已截断脱敏，无私钥）。
2. **伪造拒绝**：篡改编码坐标→`bad-signature`；攻击者密钥重签→`bad-signature`；无编码读回→`missing-encoded-params`；签名正确但读回与下发不符→`encoded-mismatch`。伪造均未结算 op，真回执随后仍可确认。
3. **重放拒绝**：重复 op 不二次注入（缓存回执）；重复回执幂等 `duplicate:true` 不改状态；回执重放到新 session→`wrong-session`；旧回执冒充新 op→`nonce-mismatch`。
4. **过期拒绝**：过期 op 到宿主不注入、回 `ACTION_EXPIRED`；截止后到达的回执→`late-receipt`，状态保持 `UNCONFIRMED`，不冒充成功。
5. **错设备拒绝**：宿主拒绝发往其他设备的 op（零注入）；其他设备正确签名的回执/ACK→`wrong-device`。
6. **回执不门控输入**：三 op 的 ACK/回执全部扣住不投递时，三次注入照常完成（状态 `PENDING`）；伪造回执被拒后下一输入照常注入并确认。echo/画面变化未被用作 ACK（本链只认签名回执+独立 ACK）。

## 测试证据

- 候选树：既有四套件 + 新整链 = **32/32 过**（`test-output.txt`）。
- `video-negative`/`video-service` 两套件在本机因缺 `jpeg-js` 模块无法启动，锁定树同病（两树一致），非本线回归，未为此装包改环境。

## 未闭合（如实登记，不冒充）

- 生产组装仍 `enabled:false`、无主密钥供给：本线未碰生产、未供钥；启用需主密钥供给方案与批准，属生产门。
- 宿主侧发送端仍未装入真实宿主（stock MeshAgent/LEA 不发 `qfHostReceipt`）；本线注入端为模拟原生编码器，证明的是协议链与负测，不是真机注入。真宿主接线（同版发送端原件）仍缺。
- `video-service.js` 尚未传 `deviceId`/`requireEncodedParams`（opt-in 默认关），接线待组装批准时一并开。
- 签名材料追加字段后，新旧版本混跑签名不互认：启用时桥侧与宿主侧必须同版同批切换，不能单边先行。
