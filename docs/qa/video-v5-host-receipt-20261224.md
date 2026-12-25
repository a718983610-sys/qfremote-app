# 视频 V5：宿主回执发送端 + 独立 ACK（隔离）

解决"命令发出≠宿主执行"的结构缺口；但**同版 MeshAgent 发送端原件缺失**，本包只交代码与合同，未装入任何现网宿主。

## bridge 侧 `host-receipt.js`

- 每操作 `issue()`：opId、session/generation、16 字节 nonce、issued/expires、safety priority。
- 回执必须带 HMAC-SHA256（session 32 字节 key）；校验 session/generation/nonce/签名/执行时间窗；重复回执幂等，不重复计数。
- 独立 ACK 与执行回执分开：只有"已验回执 + 已 ACK"才 `EXECUTED`；只有回执 → `EXECUTED_UNACKED`；只有 ACK/超时 → `UNCONFIRMED`；迟到回执记录但不改成功；过期/未知/坏签名拒绝。
- 断线：pending 全部 `UNCONFIRMED`，不自动重放；`releaseAll(pressed)` 为每个按下键生成 safety 命令，仍需回执才计执行。
- **物理松键无法由本侧证明**：返回值固定 `physicalReleaseVerified:false`，需现场回读。

## 宿主侧 `host-sender.js`

- `install()` 订阅 `qfHostOp`；先发 `qfHostAck`，再 `injectInput`，只有显式 `{executed:true, executedAtMs}` 才发 `executed:true` 回执。
- 返回布尔 true、无对象、抛错、缺字段：一律非执行证据（`NO_EXECUTION_EVIDENCE`/`INJECT_THREW`）。
- 重复 opId：重发缓存回执，不再 inject。
- 过期 op：不执行，回 `ACTION_EXPIRED`。
- 传输 close：对已记录按下键发 key-up，记录 `released/failed`，`physicalReleaseVerified:false`。

## 实测

12 个测试：安装后执行+ACK 确认、无发送端 `UNCONFIRMED`、无 ACK `EXECUTED_UNACKED`、仅 ACK 超时、伪造/错绑/重放、重复只执行一次、过期不执行、inject 抛错、布尔结果拒收、迟到回执、断线松键、已结算条目会裁剪。另有回环整链 5 动作全确认。

## 未做

M02/M03/M07：同版发送端原件、协议原文、真实宿主回执/取消/物理回读。批量在真实宿主未装上仍只能 `SENT_UNCONFIRMED`。
