# 视频负测矩阵（真实执行）

| # | 负测 | 期望 | 用例位置 | 结果 |
|---|---|---|---|---|
| 1 | 窄条冒充完整帧 | 拒收，不建立/不推进完整帧 | `video-compositor`、`video-negative`、`video-http` | 通过 |
| 2 | 旧帧/旧 seq | 拒收；旧帧不能复活；等待不误唤醒 | `video-compositor`、`video-negative` | 通过 |
| 3 | 停流后恢复 | 2s 报 `FRAME_STALE` 并请求关键帧；5s 停流；新帧才 recovered | `frame-watchdog`、`video-service` | 通过 |
| 4 | 输入重复 | 同 opId 只 inject 一次，重发缓存回执 | `video-negative` | 通过 |
| 5 | batch 穿插 | 同会话第二 batch 拒绝 `BATCH_ALREADY_ACTIVE` | `video-negative` | 通过 |
| 6 | 普通越权 | 普通 fast 降级 snapshot；batch fast 拒绝 | `video-service`、`video-negative`、`video-http` | 通过 |
| 7 | 错设备 | token/device 不匹配拒绝 | `video-negative`、`video-service` | 通过 |
| 8 | 过期/撤销 | 停流、唤醒关闭、释放、`physicalReleaseVerified:false` | `video-service`、`video-negative` | 通过 |
| 9 | 无回执/坏 ACK | 最多 `SENT_UNCONFIRMED`，不确认 | `host-receipt`、`video-service` | 通过 |
| 10 | 伪造/迟到回执 | 坏签名/错绑/迟到拒绝，不翻成功 | `host-receipt` | 通过 |
| 11 | 前置条件不满足 | 不执行动作，`precondition-timeout` | `batch-runtime` | 通过 |
| 12 | 60 秒虚报/错组 | intake 拒绝（59999、普通/到期 observed） | `video_v6_field` | 通过 |

以上均为隔离/回环/合成夹具；第 1–11 项不替代真实停流、真实取消、真实物理松键；第 12 项不产生任何真实样本。
