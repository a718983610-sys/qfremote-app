# 老蒋并行辅助：iPad 工作台布局与外观回归
基线：`7bf3c26a2f7a3445ee1c8007ee21b1d9600b692f`（集成10）。本候选不与 #4 的外观面板、注册/购钥及官网文件重叠。

## 实际修改
- `AppleApp/Sources/PadProfessionalWorkspace.swift`：本机焦点控件按实际剩余宽度选择分段/菜单，大字号直接走菜单；换行文本保留纵向完整性；第二槽消失时清理本机 B 焦点，避免恢复旧选择。工作台继续明确为本机布局预览。
- `AppleApp/Services/Tests/AppleClientServicesTests/AppearancePolicyTests.swift`：增加全部现有主题 ID、三种档位、未知/空 ID、曜石和系统图标支持的策略矩阵断言；不新增主题或变更会员规则。

## 接续与验收
1. 父线/老蒋按最新集成分支检查两个源码文件是否有重叠修改，按需择取。不要整分支覆盖。
2. macOS/Xcode 编译 AppleApp；运行 AppleClientServices 单测。iPad 全屏、窄分屏、辅助功能大字号、横竖屏；检查分段控件/菜单回退、标签换行与 VoiceOver。
3. 使用本机预览：Pro 选择 B → 降级/到期 → 普通只见 A → 恢复 Pro，焦点应为 A。单测只覆盖外观策略，不证明 SwiftUI/真机表现。
4. 真实双路远控、专业工作台实际会话、主题生成/上传/同步等不属于本候选完成范围，仍须按既有任务书验收。
5. 本轮未执行 Xcode、真机或完整 CI；不改商标资源、不部署、不签名、不合 main、不放行发布。

