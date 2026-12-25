# 视频 V5：原生编码出口 + tile 降级（隔离）

基于 440e5f2/PR20 语义的独立新增，不接生产、不改权限。`video-encoder-exit.js` 定义唯一编码出口：调用方显式注入 `native`（QFCore H.264）或 `codec`（JPEG）。**本轮没有 QFCore 原生实现，`kernelConnected` 恒 false。**

## 合同

- `probe()`：无 native → `no-native-exit`；有 encode 但 provenance 少于 8 字符 → `native-provenance-unverified`；通过才 `available:true`。
- `encode(frame)`：有 raster 且 native 可用 → `kind:'native'`；否则 JPEG 直通/重编码 → `kind:'tile-fallback'`，带 `fallbackReason`。
- 原生结果必须 `{ok:true, codec:'h264', data:Uint8Array}`；抛错/畸形 → 降级并记 `native-encode-failed`/`native-output-invalid`。
- 原生需要 RGBA raster；只有 JPEG 时降级 `native-needs-raster`，不偷偷解码再假装原生。
- 所有结果 `kernelConnected:false`；native 结果保留 provenance 供父线核对。

## 实测

6 个测试：无 native 直通、bare raster 重编码、带 provenance 原生、无 provenance/抛错降级、JPEG-only 降级、强制降级/无 codec/非法帧。Node 78/78 总套件通过。

本地 JPEG 1280×720 重编码 p50 77.6ms/p95 90.3ms（10 样本），只说明"桥 JPEG 全屏动画"成本高，不是端到端低延迟证据；正式 P1/P2 必须真机。

## 未做

QFCore 原生编码接口/实现、宿主编码参数回读、真实帧源版本均缺（M04/M05）。不得把本模块称为"已接内核"。
