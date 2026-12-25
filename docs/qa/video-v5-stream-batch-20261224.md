# 视频 V2/V3/V4：事件流、看门、batch（隔离）

## V2 事件流 `frame-stream.js`

- 持久会话发布完整帧；`latest(afterSeq)`、`waitFrame(afterSeq, timeout)` 事件唤醒，不轮询截图。
- 发布前核对 JPEG 实际宽高；窄条/尺寸不符/`complete!==true`/旧 seq 一律拒收。
- 授权由调用方 `authorize()` 给出，异常 fail-closed；普通/试用 fast → `snapshot` 降级；到期/撤权 → 停止+释放。
- `tick()` 在流模式超过 `stallMs` 发 `stalled`，新帧发 `recovered`；`revalidateMs` 复查权益。
- token 只留在会话凭证表，不进入 `get()/describe()`。

`video-http.js` 提供本机路由：`GET /session/:id/frame`（长轮询）、`GET .../stream`（NDJSON/MJPEG）、`POST .../keyframe`、`POST .../batch`、`POST .../batch/:id/cancel`；Bearer 鉴权，`checkAccess` 复核权益；MJPEG 只接受 JPEG。

## V3 看门 `frame-watchdog.js`

- 流模式 `staleMs=2000`：超时主动请求关键帧并报 `FRAME_STALE`，重试间隔 1s。
- `abortMs=5000`：仍无新帧 → `aborted`，总装随即停止流并释放，不静默挂着。
- 快照 30s 口径原样保留（`SNAPSHOT_FRESH_MS`），不混用。重复帧不刷新新鲜度。

## V4 batch `batch-runtime.js`

- 整批先校验（batchId/generation/mode/tier/动作数/重复 opId/参数大小），失败原子拒绝。
- 前置条件：`frameSeqAtLeast` 或 `dirtyRects` 与区域相交；有界等待，超时报 `precondition-timeout`，不执行任何动作。
- 总 deadline、逐动作 `expiresAtMs`、`onError:'stop'|'continue'`、`cancel(batchId)`。
- 取消/超时后剩余动作标 `SKIPPED`/`TIMEOUT`；在途动作已发生则如实记录；取消触发释放。
- `EXECUTED` 只认"已验 executed 回执 + 独立 ACK"；传输 sent → `SENT_UNCONFIRMED`；`frameSeqAfter` 只取操作后更新的完整当前帧，否则 null。
- 同一会话同时只允许一个 batch，防穿插。

## 实测

- `frame-stream` 9、`frame-watchdog` 4、`batch-runtime` 12、`video-http` 1（真实本机 HTTP 集成）、`video-negative` 8。
- Node 78/78 全绿；回环 5 动作 confirmed。
- 未接生产订阅、未挂路由、未跑真机；普通/Pro/到期三组真实路径 0。
