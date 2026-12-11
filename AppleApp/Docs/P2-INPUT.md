# P2 远控界面与输入边界
P47 原文件不改。状态标签由 RemoteSessionState 派生，空源时画面提示「无已验证画面」，FPS 和延迟未测。Metal 视图已接入占位，但不在没有授权的情况下配置真实会话或展示演示帧为真实帧。P47 的信令与重连常量保留；不通过本地界面自动发包，真实端点、租约和首帧证据仍是接入前置。

|输入|现有映射|iPhone/iPad 状态|
|---|---|---|
|点按|左键 down/up|编译接入／本地 fixture|
|拖拽|左键 down、move、up|核心提供单事件映射；连续拖拽 NOT_IMPLEMENTED|
|长按／双指点按|右键 down/up|核心有映射；识别与传输 NOT_IMPLEMENTED|
|双指滚动|wheel deltaX/deltaY|核心有映射；传输 NOT_IMPLEMENTED|
|双指缩放|无协议动作|NOT_IMPLEMENTED，明确拒绝|
|文本、功能键|逐键 down/up，不走 /text|核心有映射；现场键盘传输 NOT_IMPLEMENTED|
|多修饰组合键|本包无授权协议映射|NOT_IMPLEMENTED|

性能目标先以用户既有 P47 合同优先；启动时间、持续帧率、输入延迟、内存、电量不在此处自造验收阈值。未测值保持「未测」，后续用真机与合同原件登记。
