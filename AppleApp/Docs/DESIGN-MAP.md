# iPhone / iPad · 26 章落地对照（P0 基线，C3 限域更新）

依据附件 01 的核读存档及附件 00 的现行口径；核读不是设计全文。本表的 P1–P9 是建议工作轨，不是获批的实施顺序或新阶段定义。P0 只承认工程结构与接线，不把 UI 占位写成实现验收。

|章|设计章节|工程落点（原记录，C3 仅更新相关项）|未实现或未验范围|
|---|---|---|---|
|01|站长新增产品决定|Apple 独立 App、两端布局、无生产开关|P1–P9 保持站长口径；其余 NOT_IMPLEMENTED|
|02|iOS 免费安装与七天续签|C3 已实现准备：.github/workflows/apple-ipa-packaging.yml；AppleApp/Docs/ALTSTORE-CLASSIC.md 与 ALTSTORE-DEVICE-PROTOCOL.md：导入／刷新／恢复规程|真机识别、真实签名、安装和续签 NOT_RUN；不构成该章整体验收|
|03|蜘蛛网四端总体架构|一个 Apple target、两个本地 SwiftPM 依赖|P1–P7 四端状态互通 NOT_IMPLEMENTED|
|04|账号注册购买激活|P1 AccountPanel、AccountCoordinator、KeychainVault；未配置原生接口|P1 官网跳转、返回后服务端复验 NOT_IMPLEMENTED|
|05|设备权益重构|P1 DeviceEntitlementPanel 复用 P31 名额及保留/再核验语义|P2 共享移动名额池、恢复核验/Keychain NOT_IMPLEMENTED|
|06|3.0 全量功能继承|六入口及明示未实现状态|P1–P9 原合同与 21/41/38 不重编号；产品功能 NOT_IMPLEMENTED|
|07|iPhone 原生架构|PhoneNavigation，纵向 NavigationStack|P1–P6 实际场景、触控遥控 NOT_IMPLEMENTED|
|08|iPadOS 专业工作台|P4 PadProfessionalWorkspace：分栏、文件面板、门控双槽位|P5 横屏交互、分屏/外设/Pencil/双目标 NOT_IMPLEMENTED|
|09|远控优化|P2 RemotePanel、OfflineRemoteAssembly 与本地输入映射／退避接口|P3–P5 真实链路、输入、性能验收 NOT_IMPLEMENTED|
|10|文件剪贴板系统集成|P3 原生选择器、显式粘贴与系统分享；远端传输接口|P4 文件/剪贴板/分享、安全权限 NOT_IMPLEMENTED|
|11|内置 AI 四端适配|P7 已有本机演示入口、显式授权和未知默认处理；真实接口未接|P6 内置 AI 及独立授权 NOT_IMPLEMENTED|
|12|好友聊天论坛活动|P5 本地硬截止与服务端状态门，未核验则隐藏入口；不改活动账|P6 社交、活动、同步及截止 NOT_IMPLEMENTED|
|13|视觉体系重构|P6 本地深浅和曜石色门控；真机应用图标切换未验|P7 权威主题与可访问性矩阵 NOT_IMPLEMENTED|
|14|商标永久规范|P31 标准 A AppIcon、B 原图展示；不修改图片|P7 平台容器、设备像素表现及候选 Pro NOT_IMPLEMENTED|
|15|四端登录页|Apple 登录页导航及原始品牌 B 标|P1 登录、购买引导、受限流程及其他端页面不在本包 NOT_IMPLEMENTED|
|16|官网与专题页联动|P8 无签名设备归档、元数据测量及 P46 候选回填流水线；C3 已实现离线源字段模板 AppleApp/Distribution/altstore-source.template.json（downloadURL 为空）|P8 官网下载、校验、版本归档 NOT_IMPLEMENTED|
|17|技术选型|Swift/SwiftUI/UIKit，VideoToolbox/Metal 通过 P47 引用|P3–P5 真机媒体/外设 NOT_IMPLEMENTED|
|18|服务端与后台联动|无真实后端配置；依赖层保留|P1–P6 API 与后台联动 NOT_IMPLEMENTED|
|19|安全隐私风控|P0 不发网络请求、不收凭证、不送远端输入|P1–P7 真机安全与隐私链 NOT_IMPLEMENTED|
|20|后台运行与系统限制|不申请后台模式，无持久远控服务|P5/P8 平台限制与降级能力 NOT_IMPLEMENTED|
|21|性能质量目标|无性能宣称；空源不产帧|P9 基准与真机性能 NOT_IMPLEMENTED|
|22|测试矩阵（28 项）|独立 unsigned CI；产品矩阵保持 0/28|P9 真机和全矩阵 NOT_IMPLEMENTED|
|23|实施阶段 P0–P9|本包仅 P0 工程基底|P1–P9 NOT_IMPLEMENTED，另包|
|24|连锁变更核验|分支隔离，不改其他工作流或冻结版本|P9 全量联动核验 NOT_IMPLEMENTED|
|25|待补齐合同和证据|只显示 00 给定价目，不引入 R4 废口径|P1–P9 双余额完整合同、系统音频、生产证据 NOT_IMPLEMENTED|
|26|总体建设结论|工程预览，未获生产资格|P9 Apple 后续独立验收；整体交付 NOT_IMPLEMENTED|

P0 的展示价目：普通 ¥2 1 天、¥6 7 天、¥9.9 30 天、¥18 永久；Pro ¥2 1 天、¥6 7 天、¥18 30 天，无永久 Pro；2000 积分换 7 天 Pro。只读说明，无付款、兑换、发钥或激活。
