# 视频 V5：生产接线与冻结边界（隔离）

`video-service.js` 是唯一总装点：compositor + encoder exit + event hub + watchdog + batch + receipt + release。**`config.enabled` 默认 `false`**，未显式改 true 时 `open()` 直接返回 `VIDEO_STREAM_DISABLED`，不读 token、不建会话、不发帧。

## 合入语义（与 PR20 对账）

- `(0,0)` 全尺寸才是关键帧；`(0,0)` 窄条是 delta。
- 合成 `frameSeq=tileSeq+1`；只由完整/当前/非 stale 帧推进。
- 被拒 tile 消耗序号，`invalidate` 保留水位；只有 `reset` 清空（新会话/新代）。
- 普通 fast 拒绝并降级 snapshot；有效 Pro 才 stream；到期/撤权停止并释放。
- 无 codec → snapshot-only；无回执通道/宿主 → batch 不确认。
- 不改任何权限入口；`authorize`、`sendHostOp`、`receiptKey`、`requestKeyframe`、`releaseInput` 全由父线注入。

## 失败闭环

| 情形 | 行为 |
|---|---|
| authorize 抛错 | `AUTH_UNAVAILABLE`，不建会话 |
| codec 缺失 | snapshot 降级，`codec-unavailable` |
| native 无 provenance/失败 | JPEG tile 降级，带原因 |
| 发布窄条/尺寸不符 | 拒收，不推进 seq |
| 流停滞 2s | 请求关键帧 + `FRAME_STALE` |
| 停滞 5s | 停流、释放、等待者收到关闭 |
| 撤权/到期 | `ENTITLEMENT_*` 停流+释放，`physicalReleaseVerified:false` |
| batch 无回执 | `SENT_UNCONFIRMED`，`ok:false` |
| batch 穿插/重复 op | 拒绝，不执行 |

## 本地整链

`tools/qfr-cohort/video-loopback.cjs`：合成 tile → 完整帧 → batch → qfHostOp → injectInput → ACK+回执 → confirmed；断线发 key-up。报告 `real_device:false`、`physical_release_verified:false`，不是现场证据。

## 未做

未合入 qfremote 仓（无源码树，M01）、未挂生产 HTTP、未装宿主发送端、未改权限、未部署。启用前按 `MISSING.md` 与 `INTEGRATION.md` 检查单执行。
