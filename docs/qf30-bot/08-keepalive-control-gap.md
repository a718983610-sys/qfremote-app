# 网页保活和控制通道（第八批）

`server/product-session/web-keepalive-policy.cjs` 已由 `server/product-session/gateway.cjs` 的 `evaluateKeepaliveHeaders` 调用。请求带 `x-qfr-keepalive-event` 时，主动断开、撤权、授权到期、设备不在、设备离线都不会放行这次恢复。策略结果固定 `controllable: false`。

网页脚本在原设备离线时按 2、4、8、16、32 秒退避，最多 5 次，然后停止。主动断开会清掉 `heldResume`。

## 缺的已授权控制通道

保活恢复只回到只读画面，不打开控制。

- 只读画面在 `server/product-session/readonly-worker.cjs` 和网页 `qfReadNativeView`。
- 控制要有单独注入的 `resolveTouchPort`，并且宿主回执通过 `server/product-session/touch5-session.cjs`。
- `server/product-session/host-control-consent.cjs` 是另一段同意，没有挂到保活恢复上。

所以恢复成功也不等于可以操作。负测要求：只读决策不能变成 `controllable: true`。真机五项触控仍未验收。
