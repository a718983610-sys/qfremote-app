# 正式入口接线缺口的仓库依据

这里记录源码合同与装配边界，不能当作真机测试通过。开工基线 b7a1293b 和运行源码 a233b478 的这些入口文件没有在本候选修改；未取得现网字节，不能推定生产使用哪一路。

| 位置 | 当前仓库实际格式/装配 | 本候选尚缺 |
| --- | --- | --- |
| `windows/product-desktop.js`，`view()` 的帧处理 | `api.view/resume/pull` 给出完整 `width/height/pixels`，按 RGBA `ImageData` 绘制；代码限制到 960×540；输入能力另由 `askTouch` 获取 | 桥的 JPEG rect-refs 与光标消息没有直接进入这个端口。须由实际受信 composition 绑定同设备、同会话及媒体/输入权限；不能把参考 SDK 换进去就声称正式软件已接通 |
| `android-app/lib/app/session/qf_native_product_contract.dart` | 合同是 `qfr.readonly.rgba.v1` / `application/vnd.qfr.view-rgba.v1`；注释明确 official application 当前不提供 binding。`bindTouch` 独立、默认没有控制 | 批准的 `QfrNativeProductBinding`、实际软件端口、真实登录/设备范围及控制端口。不能用浏览器登录、深链或测试身份填充信任材料 |
| `android-app/lib/main.dart` 的 `runQfrApp/sessionRoot`，`qf_native_android_bootstrap.dart` | 原生产品 binding 是 app composition 参数，bootstrap 读取明确构建输入；旧 WebView/iframe 相关文件同时留在树里 | 要按父线批准的实际入口与构建装配验证，不能根据遗留注释认定它就是当前正式运行路径；本轮未做 APK/实机 |
| `server/webapp/app-a83b8652.js` 的 `qfReadNativeView/startView` | 产品目录入口有 QFV1 完整 RGBA 流读取、`putImageData` 和独立注入的触控端口；是否启用由 HTML 的 `data-qfr-readonly-view=view-v1` 选择。它不是本候选的 JPEG recipe renderer | 把实际授权媒体端口/控制端口与 Pro 选择、持续会话和光标合同对齐。旧 iframe 阶段机代码仍在同文件，不应仅凭这些旧代码或注释声称 Web 产品画面一定来自 iframe |
| `server/product-session/NATIVE-SOFTWARE-VIEW.zh-Hans.md` | 文档明确“源码及隔离联测，不是正式生产通道”；引用内核 317d0f2e548bb16182e08884891105e0633a4fad 和受保护 gateway/worker/签发装配 | 该源对象/批准构建件在本任务未取得。内核 C01 不能冒充这个构建；父线先核对实际源/ABI/字节 |
| `server/assistbridge/src/kvm.js` 的 cmd88 | 实际包只给标准光标 shape，候选另带本地消息 seq/generation；没有宿主 XY、自定义 bitmap 或 hotspot | 由宿主协议/OS 采集方定义并签定 `CursorState(session,generation,display,seq,x,y,shape,hotspot,visible,scale)`。当前位置未知就保持 null，不根据本地指针冒充宿主位置 |

已执行的参考层检查是独立的：真实 Chromium 解码/像素/区域恢复/隐藏光标、SDK rect-refs 重建、迟到/乱序/缺块和队列预算测试。它们没有经过上述正式端口，也没有物理屏幕、Win32 注入或 Android 触控，不能填补这些装配缺口。

建议由父线指定实际发布入口、批准的 runtime/core 版本、媒体端口及输入权限装配，再把 `ViewPort.present(recipe)` 与 `CursorPort.update(state)` 绑定同一控制会话/原设备/代次及实际视口变换。`presented` 只证明本地画面提交；`SENT_UNCONFIRMED` 只证明提交状态；独立执行证明只能由真正 OS 注入完成后签发。缺少批准材料时保持诚实不可用/未确认，不能造生产 signer、身份或入口。

付费 SDK 快照恢复也要明确：现有 lifecycle 用例实测规定显式 opt-in 才轮询，丢回包以 QFR_SNAPSHOT_UNKNOWN 诚实暂停，不重试可能已扣额的请求。这不是完整快照自动恢复已达标的证明。建议 API/计费维护者确认按控制会话、原设备、requestId/cursor 返回同一已计费结果与查询/持久去重合同，再接入自动恢复；不能为满足自动重连而悄悄重复扣额。本项归 G3 的通道装配与恢复合同。
