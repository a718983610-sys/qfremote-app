# QFRemote 3.0 无影用户体验对标与独立证据清单

日期：2026-12-31 · 固定参考主线：`f0a7fa3a1ad204740a3eaecb0a2bff1157a391aa`。仅为设计与验收证据清单，不是功能实现或远程控制施工单。三端 Windows / Android / 网页（电脑版与手机版视口）；Apple 原生 3.0.1 后置。当前 **UX 项 0/11 经独立验收，七件治理仍 HOLD，正式 0/8**。

## 核心判断

- 移动体验：官方手势与键盘文档有明确参考点，但部分示例来自特定版本和企业场景；不能当作 Android、Windows 或 Web 的实测。
- 无影公开指标区分不同观测量；本次未获得可公平对比的首帧/延迟数值，不能声称QFRemote已更快或达到某个毫秒数。
- 无影 Web 资料明确小屏限制。QFRemote 手机浏览器适配应作为独立验收目标，不应混称已实现的无影能力。
- 体验顺滑与授权独立：拒绝、撤回、停止、权限边界、数据分类和真实确认优先；不复制个人版默认同步或不适用的云端资源行为。

## 非操作性的验收顺序

先确定可理解的授权/停止/拒绝/数据选择及错误状态，再评估键盘、手势与三端布局；最后由独立责任人提供真实同头证据，评估画面与指标的可读性。只表示审查侧重点，不是远程接入、实时控制、文件传输或性能优化步骤。

## 11 项用户可见目标与证据口径

### U01 · 文字焦点与软键盘

- 官方对标：[S02](https://help.aliyun.com/zh/wtc/user-guide/use-keyboard-in-mobile-client/)、[S04](https://help.aliyun.com/zh/edsp/support/faqs-about-clients)、[S12](https://help.aliyun.com/zh/wtc/user-guide/web-client)，证据类别 `DOCUMENTED_WITH_VERSION_LIMIT`。
- QFRemote 建议体验：已获授权的文字编辑场景中，软键盘出现与焦点、用户偏好相符；提供显眼的人工唤出/关闭入口。焦点来源和收起状态清楚，避免遮挡关键提示；可使用辅助技术访问。
- 适用端：Android、Web-mobile。桌面硬件键盘不是手机键盘；Android与移动Web须分别验，不能以示例iOS章代替。
- 独立证据：同一冻结版本中脱敏的文字焦点、非文字区域、键盘可见/关闭及偏好状态 UI 证据，附版本与无障碍记录。
- 失败/例外：非文字场景误弹、拒绝权限、焦点不确定时仍应保留明确关闭/取消，不能宣称已可输入。
- 授权与隐私：用户知悉并选择当前编辑范围，不读取背景输入或敏感字段，不因偏好而绕过既有授权。
- 治理依赖：H1、H3、H5、H6。**HOLD，未实测**。

### U02 · 复制粘贴的可见交互

- 官方对标：[S03](https://help.aliyun.com/zh/wtc/user-guide/set-interaction-mode-of-mobile-client)、[S10](https://help.aliyun.com/zh/edsp/transfer-files)、[S11](https://help.aliyun.com/zh/wuying-workspace/security-and-compliance/security-white-paper)，证据类别 `DOCUMENTED_WITH_CLIENT_LIMIT`。
- QFRemote 建议体验：用户明确选择后，复制和粘贴的可见入口与状态易懂；同一应用内动作和跨设备文本共享用不同说明。不存在自动读取、隐形共享或仅凭颜色的成功标记。
- 适用端：Android、Web-mobile、Windows、Web-desktop。官方Android快捷按钮并不证明所有浏览器同等支持；个人版默认同步不是我们的默认许可。
- 独立证据：同版界面中源/目标类别、授权提示、用户确认和最终状态的脱敏证据；只用无敏感内容的既有合法证据。
- 失败/例外：权限被拒、撤回、内容不支持或结果未知须显示相应状态，不报告成功或自动重试。
- 授权与隐私：跨边界文本共享须显式选择、独立同意与策略允许；不自动访问系统剪贴板。
- 治理依赖：H1、H3、H5、H6、H7。**HOLD，未实测**。

### U03 · 双触选择与打开动作

- 官方对标：[S01](https://help.aliyun.com/zh/wtc/user-guide/use-gestures-in-mobile-client)、[S03](https://help.aliyun.com/zh/wtc/user-guide/set-interaction-mode-of-mobile-client)，证据类别 `DOCUMENTED_EXAMPLE_NOT_ANDROID_TEST`。
- QFRemote 建议体验：选中和打开的可见反馈应可区分、符合用户预期；不便使用手势的人也能看到同义的可访问入口。
- 适用端：Android、Web-mobile。官方表以企业版iOS示例为主；QFRemote不做Apple原生，Android/Web实际可用性须独立取证。
- 独立证据：已有授权场景下的脱敏界面状态证据能区分选中、打开结果与未知状态，附各端版本及可访问性观察。
- 失败/例外：重复动作、目标不清楚、权限或状态未知时，界面不冒称应用已打开；可停止与取消。
- 授权与隐私：仅在明确同意与当前设备范围内呈现操作状态，不能扩大控制权限或以手势代替授权。
- 治理依赖：H1、H3、H5、H6。**HOLD，未实测**。

### U04 · 长按与上下文菜单

- 官方对标：[S01](https://help.aliyun.com/zh/wtc/user-guide/use-gestures-in-mobile-client)、[S03](https://help.aliyun.com/zh/wtc/user-guide/set-interaction-mode-of-mobile-client)，证据类别 `DOCUMENTED_EXAMPLE_NOT_ANDROID_TEST`。
- QFRemote 建议体验：用户能发现上下文菜单，菜单来源、关闭方式和焦点清晰；若提供触感提示，应可关闭且只表示本地交互，不等同实际操作结果。
- 适用端：Android、Web-mobile。官方手势示例不直接证明Android/Web实现；硬件鼠标的菜单可使用同义状态，非强制同一动作。
- 独立证据：同版脱敏的菜单显示/取消、焦点和可访问名称状态证据；不可将触感记录当成远端成功。
- 失败/例外：取消、权限不足、菜单不可用或状态未知时给出易读提示，不能误触发其他操作。
- 授权与隐私：菜单中的外发或危险动作继续遵循现有权限与确认；触摸动作不能授予能力。
- 治理依赖：H1、H3、H5、H6。**HOLD，未实测**。

### U05 · 滑动与滚动阅读

- 官方对标：[S01](https://help.aliyun.com/zh/wtc/user-guide/use-gestures-in-mobile-client)、[S03](https://help.aliyun.com/zh/wtc/user-guide/set-interaction-mode-of-mobile-client)、[S04](https://help.aliyun.com/zh/edsp/support/faqs-about-clients)，证据类别 `DOCUMENTED_EXAMPLE_NOT_ANDROID_TEST`。
- QFRemote 建议体验：滑动阅读的界面反馈自然，滚动、选择、拖动的状态易区分；为不同握持习惯、辅助技术与小屏保留合理的可理解入口。
- 适用端：Android、Web-mobile。官方示例说明手势类别，不证明不同应用都可用同一滑动方式或相同性能；桌面滚动另作平台适配。
- 独立证据：已获授权且脱敏的阅读位置变化、取消状态、可访问入口和小屏布局观察记录，对应固定版本。
- 失败/例外：在非滚动区域或受限场景避免误报动作已发生；焦点错误、网络中断时提示真实状态，不自动扩大操作。
- 授权与隐私：界面可用性不改变已有同意、设备绑定和撤权边界。
- 治理依赖：H1、H3、H5、H6。**HOLD，未实测**。

### U06 · 初次可见画面与等待状态

- 官方对标：[S05](https://help.aliyun.com/zh/edsp/view-cloud-computer-metrics)、[S06](https://help.aliyun.com/zh/wuying-workspace/connect-to-cloud-computer-via-desktop-client)，证据类别 `METRIC_CONCEPT_ONLY_NO_COMPARABLE_VALUE`。
- QFRemote 建议体验：区分连接请求、等待、第一张真实完整可见画面、加载失败及超时；不能把占位图或缓存画面称作当次首帧。
- 适用端：Windows、Android、Web-desktop、Web-mobile。查阅资料未找到同口径无影首帧数值承诺；本项没有拟定性能阈值，不是性能优化或技术施工。
- 独立证据：独立授权验收的同版可见画面时间记录与边界说明，包含设备/环境分类和失败、取消、缺测样本，不录入屏幕敏感内容。
- 失败/例外：显示空白、过时画面、错误和权限缺失必须与真实可见状态区分；不以假画面掩盖失败。
- 授权与隐私：未授权、撤销、拒绝的情形优先真实告知，不为首帧或速度指标越过权限。
- 治理依赖：H1、H2、H3、H5、H6、H7。**HOLD，未实测**。

### U07 · 延迟、画面与确认口径

- 官方对标：[S05](https://help.aliyun.com/zh/edsp/view-cloud-computer-metrics)、[S07](https://help.aliyun.com/zh/wtc/support/cloud-computer-disconnection-error-codes)，证据类别 `METRIC_CONCEPT_ONLY_NO_COMPARABLE_VALUE`。
- QFRemote 建议体验：用户界面中的网络状态、视觉等待和独立确认标识含义清晰；显示未测或未知，不用网络数字冒充完整体感，也不把瞬间视觉响应写成执行证明。
- 适用端：Windows、Android、Web-desktop、Web-mobile。官方指标类别可借鉴，未获得同网络、同设备、同定义的无影与QFRemote独立样本；不承诺快慢排名、毫秒或帧率数值。
- 独立证据：审阅已授权独立测试记录的指标名称、观测边界、版本与环境、样本数及失败/缺测说明，汇报统计定义明确。
- 失败/例外：网络良好但动作未确认、返回中断、样本不足时保持分账；禁止使用漂亮数字掩盖失败。
- 授权与隐私：指标仅用于解释用户体验，不能改变授权检查、拒绝、撤销和安全决策，也不采集不必要的屏幕/输入内容。
- 治理依赖：H3、H5、H6。**HOLD，未实测**。

### U08 · 连接状态、断开与停止

- 官方对标：[S06](https://help.aliyun.com/zh/wuying-workspace/connect-to-cloud-computer-via-desktop-client)、[S07](https://help.aliyun.com/zh/wtc/support/cloud-computer-disconnection-error-codes)、[S09](https://help.aliyun.com/zh/wuying-workspace/user-guide/initiate-remote-assistance/)，证据类别 `DOCUMENTED_WITH_AUTHORIZATION_LIMIT`。
- QFRemote 建议体验：用户可区分未连接、请求中、已连接、用户主动停止、异常中断、授权拒绝或终止；持续可见停止入口及设备身份，用文字说明状态而非仅用颜色。
- 适用端：Windows、Android、Web-desktop、Web-mobile。无影是云端资源体系，断连与云主机电源不同；本地受控设备不照搬自动电源或默认授权行为。
- 独立证据：同一固定版本的脱敏状态文本、已获同意的对象身份标记、停止/拒绝/撤销显示及独立证据归属。
- 失败/例外：用户主动停止后维持停止；错误、撤销或授权不明时不显示已连接，也不暗示可继续操作。
- 授权与隐私：须有明确同意和有效授权；拒绝、无回应与撤销不能当成允许，停止入口始终可发现。
- 治理依赖：H1、H2、H3、H4、H5、H6。**HOLD，未实测**。

### U09 · 中断后的恢复意图与目标确认

- 官方对标：[S06](https://help.aliyun.com/zh/wuying-workspace/connect-to-cloud-computer-via-desktop-client)、[S07](https://help.aliyun.com/zh/wtc/support/cloud-computer-disconnection-error-codes)、[S08](https://help.aliyun.com/zh/wuying-workspace/user-guide/view-session-monitoring-information/)、[S09](https://help.aliyun.com/zh/wuying-workspace/user-guide/initiate-remote-assistance/)，证据类别 `DOCUMENTED_DISTINCTION_NO_AUTOMATIC_RESUME_PROOF`。
- QFRemote 建议体验：异常中断、返回原工作状态与重新开始是不同用户情形，界面呈现真实状态、原目标标记及是否需再次确认；显式停止仍为停止。
- 适用端：Windows、Android、Web-desktop、Web-mobile。官方同会话返回属于特定企业环境，不能推出任意终端都自动恢复，也不能承诺跨端后台运行或无条件重连。
- 独立证据：已授权独立观察记录能区分正常保留、状态不可确认、明确停止、授权撤回与不同目标情况；仅记录脱敏目标标记与结果。
- 失败/例外：原目标身份或授权无法核验、不再同意、退出、换账号/设备时不得显示已恢复或切换到其他目标。
- 授权与隐私：每次有效权限边界仍必须成立；不能在用户停止或授权撤回后无感恢复，不应通过跨端体验扩权。
- 治理依赖：H1、H2、H3、H5、H6、H7。**HOLD，未实测**。

### U10 · 文件及跨边界数据体验

- 官方对标：[S10](https://help.aliyun.com/zh/edsp/transfer-files)、[S11](https://help.aliyun.com/zh/wuying-workspace/security-and-compliance/security-white-paper)，证据类别 `DOCUMENTED_WITH_DATA_AND_CLIENT_LIMIT`。
- QFRemote 建议体验：独立显示数据类别、方向、范围、使用者选择及结果/取消/失败。清晰说明能力不适用时的限制，避免误将进度当成功；不默认同步或暴露隐私内容。
- 适用端：Windows、Android、Web-desktop、Web-mobile。不同产品版别、操作系统、权限和客户端的数据能力不同；不以个人版的默认同步或磁盘能力作为QFRemote目标。
- 独立证据：现有合法授权的脱敏证据记录范围提示、同意/拒绝、取消、结果未知或完成状态，并证实数据类别与现行策略一致；本次不转移文件。
- 失败/例外：方向不明、用户拒绝、策略限制、取消、断开或结果不可确认时不能继续或宣告成功。
- 授权与隐私：明确按必要范围、方向和用户选择授权；后台不得读写不必要数据，使用现有合规保留和审计。
- 治理依赖：H2、H3、H4、H5、H6、H7。**HOLD，未实测**。

### U11 · 三端视觉一致与平台例外

- 官方对标：[S03](https://help.aliyun.com/zh/wtc/user-guide/set-interaction-mode-of-mobile-client)、[S04](https://help.aliyun.com/zh/edsp/support/faqs-about-clients)、[S12](https://help.aliyun.com/zh/wtc/user-guide/web-client)，证据类别 `DOCUMENTED_PLATFORM_DIFFERENCE`。
- QFRemote 建议体验：Windows、Android与桌面/移动Web采用共享语义、可理解的状态文本及一致视觉层级；小屏适配是我们的独立验收目标。黑白灰为主，Pro黑金限会员识别，不用品牌蓝；状态不只靠颜色。
- 适用端：Windows、Android、Web-desktop、Web-mobile。官方Web明确小屏边界，不能直接认为无影Web与移动原生体验一致；Apple原生留3.0.1，不在本次对标。
- 独立证据：三端固定版本及移动/桌面浏览器的脱敏界面记录，核对键盘/菜单标签、字体层级、焦点、关闭/取消、方向变化与错误含义；分别登记不适用项。
- 失败/例外：端间不可用、不支持或适配缺失时明确说明，不以漂亮截图掩盖实际差异，不让用户失去停止或权限提示。
- 授权与隐私：端间一致决不能降低登录、设备绑定、明确授权、撤销、数据范围或合规义务。
- 治理依赖：H1、H2、H3、H4、H5、H6、H7。**HOLD，未实测**。

## 七件治理依赖（与11项不同计数）

| 依赖 | 原任务 | 本对标的关联 | 口径 |
|---|---|---|---|
| H1 | Android 同版原生与触控 | UX证据须对应批准的Android版本；旧隔离或不同头证据不抵账。 | HOLD |
| H2 | Windows 同版安装生命周期 | 桌面入口与信息呈现须由独立同版验收凭证支持；不由文档推定构建或安装成功。 | HOLD |
| H3 | 宿主独立确认 | 用户可见反馈与独立确认不是同一事实；无独立证据保持未确认。 | HOLD |
| H4 | 反馈同号 | 清楚显示用户反馈状态、编号与失败；真实送达独立取证，不在本轮提交。 | HOLD |
| H5 | 注销/授权/留存治理 | 拒绝、撤销及已终止状态不得被体验目标越过；采样与日志遵循同意和留存范围。 | HOLD |
| H6 | 521及同版身份 | 逐项证据须归属同一固定头、版本、日期、边界和结果。 | HOLD |
| H7 | MC正式分发治理 | 各端可用能力必须与正式验证的载荷身份一致；不声称迁移/清零已完成。 | HOLD |

## 独立证据表的最小信息

- 本对标是公开官方文档研究，不是无影或QFRemote现场测试，不推定现有代码缺失或已完成。
- UI表达尽量简洁；有效授权、设备绑定、明确同意、拒绝、撤销、停止和数据最小化优先于顺滑体验；无权或未知时不报告成功。
- 记录证据只需合法授权、去标识化、同一固定头/版本、日期、用户可见状态、环境类别、结果及来源。避免屏幕私密信息、密码、原始输入/剪贴板内容、完整真实文件或账号设备标识。
- 不得以隔离、文案、静态样式、模拟、旧头或供应商说明抵正式实证。没有可比资料不编造首帧、延迟或性能目标承诺。
- 不复制无影图形素材或界面截图；跨端共享语义，不强迫同一布局，不复制默认同步、自动授权或其他策略。

每条记录至少关联：固定头、客户端版本、平台/视口类别、日期/来源、已同意范围、脱敏可见状态、结果或未知、适用限制、独立审核回执。任何一条缺证，记 HOLD 或适用边界，不以其他端、供应商说明或旧结果补绿。

## 官方来源登记（访问日期 2026-12-31）

- **S01** [移动手势说明](https://help.aliyun.com/zh/wtc/user-guide/use-gestures-in-mobile-client)：官方描述选择、打开、上下文菜单与滑动等触摸交互；手势说明的示例环境是企业版 iOS V7.7，不可外推为 Android/Web 实测。
- **S02** [移动输入法说明](https://help.aliyun.com/zh/wtc/user-guide/use-keyboard-in-mobile-client/)：移动输入法可在编辑状态自动出现，也有用户主动唤出的入口；示例版本和外接键盘条件有限。
- **S03** [移动操控模式说明](https://help.aliyun.com/zh/wtc/user-guide/set-interaction-mode-of-mobile-client)：官方区分触控与鼠标两种模式、可选触感提示，并说明 Android 端存在随场景变化的常用操作按钮。
- **S04** [个人版客户端常见问题](https://help.aliyun.com/zh/edsp/support/faqs-about-clients)：官方记录非文字场景误弹键盘、跨端显示不一致等体验问题；键盘自动提示可由用户关闭。
- **S05** [个人版状态指标](https://help.aliyun.com/zh/edsp/view-cloud-computer-metrics)：网络质量和云端往返指标是不同观测量；还有帧率、分辨率、画质等可见信息。该资料未给可比较的首帧耗时或延迟数值承诺。
- **S06** [企业版连接与断连](https://help.aliyun.com/zh/wuying-workspace/connect-to-cloud-computer-via-desktop-client)：已分配资源以设备卡片呈现，连接、断开与电源状态区分；单设备登录后自动连接是另一个可选场景。
- **S07** [连接失败和异常断开说明](https://help.aliyun.com/zh/wtc/support/cloud-computer-disconnection-error-codes)：文档区分连接失败、超时、异常中断以及网络、设备等类别；这里只参考可理解的错误反馈，不采用诊断命令或操作方法。
- **S08** [企业版连接监控](https://help.aliyun.com/zh/wuying-workspace/user-guide/view-session-monitoring-information/)：文档区分会话断开后再进入原会话与会话注销后进入新会话；监控信息受访问权限约束。不能据此主张任意自动恢复。
- **S09** [企业版远程协助](https://help.aliyun.com/zh/wuying-workspace/user-guide/initiate-remote-assistance/)：协助请求须获正在使用者接受；用户拒绝或未回应，不能视为同意。这里只对标用户授权体验。
- **S10** [个人版文件传输说明](https://help.aliyun.com/zh/edsp/transfer-files)：有独立的文件传输与剪贴板体验，支持程度因客户端和系统而异；该个人版的同步默认值不照搬到QFRemote。
- **S11** [企业版安全白皮书](https://help.aliyun.com/zh/wuying-workspace/security-and-compliance/security-white-paper)：资料指出数据方向、类型与传输授权可受策略限制，并强调告知、同意、最小化及审计保留；只参考授权边界，不复制内部技术。
- **S12** [Web 客户端登录和使用](https://help.aliyun.com/zh/wtc/user-guide/web-client)：官方指出 Web 端小屏体验有限，移动浏览器需要独立虚拟键盘入口。这不等同于手机Web原生体验已达标。

## 交付限制

本清单不执行、优化或修改远程输入、连接恢复、剪贴板、文件通道、宿主、鉴权、安全防护、安装或发布；没有现场操作、视频、产品运行或真实数据传输。静态检查只证明11项覆盖、7项治理映射和引用结构完整。**正式验收仍0/8。**
