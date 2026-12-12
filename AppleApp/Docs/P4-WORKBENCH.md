# P4｜P33 原型七屏逐项对照

实收 14 号件 w2/README.md 和 w2/ipad-workbench.html，以 SwiftUI 原生实现，不使用 HTML 壳。入口为 PadWorkspace 的「工作台」。

|原型项|原生落点|未纳入的原因|
|---|---|---|
|横屏双目标|PadProfessionalWorkspace regular HStack，各槽位空态、Pro 核验后可本地聚焦|无两路真实授权会话，不展示假帧或在线|
|会话与文件|组件内显式可收展本机文件面板，复用 SystemIntegrationPanel|无远端文件通道，远端不假传输|
|外接屏|原生工作台文案说明|真实独立输出需外屏与生命周期验证；NOT_IMPLEMENTED|
|竖屏|紧凑宽度改 VStack、系统 NavigationSplitView 折叠|iPad 真机分屏未测|
|键鼠触控板|本地文件面板快捷键 Command+Shift+F 与原生系统操作|远端派发和硬件专门验收 NOT_IMPLEMENTED|
|Apple Pencil|明示未接|不拿手指拖动冒充笔事件；Pencil 标注 NOT_IMPLEMENTED|
|深浅与减少动态|SwiftUI 跟随系统，本地布局动作不置自定义过渡|主题切换待 P6；尚无设备截图证明|

PiP 是系统能力，不以普通视图浮层冒充。双槽骨架并不是两个实时会话，iPhone 导航仍只显示原有入口。
