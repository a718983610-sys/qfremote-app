# APPLE-WHOLE-P1P9 取回记录

- 包名：APPLE-WHOLE-P1P9（iPhone 端 P1–P9 整包实施，链上最后一包）
- 登记号：QFR-300-APPLE-WHOLE-P1P9-20261211-001（REPORT 正文出现 1 次；交付消息正文出现 0 次）
- 交付时间：2026-12-11 17:24 CST（老蒋消息，页面时间 5:24 PM）
- 取回时间：2026-12-11 17:24–17:27 CST，本巡查浏览器下载（cloud 1，browser-task:bf8023ff-599d-50f5-aabd-eb411846ec49）
- 状态：RETRIEVED（链上最后一包，按 iPhone 端整链规则按第 3 步原样汇报）

## 交付消息逐字

「老大，P1–P9 候选源码、报告全文和证据包已交付，整体验收是 PARTIAL，不能标注苹果端已完成。GitHub 分支的最终提交是 fa4e60a10ddb32ce42ff2b9b010768b1f48368f2，P0–P9 各步骤提交都在报告里。Mac CI 已构建并验真 Astra 复核修正后的未签名 IPA。首次 iPhone 模拟器显示了主界面，iPad 启动超时；新版烟测封包时仍在跑，我会核对最终回执。38 项待验证记 8 PASS／1 FAIL／29 NOT_RUN。P47 的两项 Metal 测试仍失败；真实账号、远控联调、真机与签名未验。未合入、未部署、未发版，REL 0/5、3.0.0 NO-GO 不变。附件含报告全文、源码、IPA、元数据和各项证据。APPLE-WHOLE-P1P9-DELIVERY-20261211.zip：9,290,925 B，SHA-256 433168a1439bc4d76a8bd4b4da3f8c0881c21ec6f9f0c617951a170339ca4daa。」

其前一条进展消息（5:22 PM）逐字：「修复后的未签名 IPA 已重新构建，文件和元数据的 SHA 都对上了。第一轮 iPhone 模拟器确实启动并显示主界面，iPad 启动超时；新版还在复测这一项，我会在全文里把两轮结果分开写。」

## 交付文件（2 件，本目录存档）

- APPLE-WHOLE-P1P9-DELIVERY-20261211.zip：9,290,925 B，SHA-256 433168a1439bc4d76a8bd4b4da3f8c0881c21ec6f9f0c617951a170339ca4daa，与交付消息所载逐项一致；testzip 干净，207 个成员，未压缩合计 12,169,087 B（含 00-TASK.md、REPORT.md、ACCEPTANCE-FINAL.md、STAGES.md、MANIFEST.sha256、SwiftPackage、AppleApp 工程、DISTRIBUTION 未签名 IPA、EVIDENCE/CI 日志与截图）。
- REPORT-20261211-092431.md：6,883 B／55 LF，SHA-256 77ddfdfc9da2ca0835c2e391e2c67a2e2dbad51ba9d53877e093e57a462513d7；登记号正文出现 1 次，最终提交 fa4e60a1…出现 1 次；与 ZIP 内 REPORT.md 逐字节相同（cmp 一致）。

## 结论要点（REPORT 正文）

- 结论 PARTIAL：九阶段有提交与逐项交付，不能登记苹果端整体产品完成；工作分支 ci/apple-iphone-scaffold，实交 HEAD fa4e60a10ddb32ce42ff2b9b010768b1f48368f2；实收唯一外 ZIP 12,026,435 B／SHA c3c95d4d…与本巡查整包喂前验包值逐项一致，19 成员 CRC 通过，17 内容件逐一与清单匹配；P0 起点 fc45cd88…，没有重建 P0。
- 38 项待验证：8 PASS／1 FAIL／29 NOT_RUN；P47 两项 Metal 测试仍失败（未改、未跳过、未下调阈值）；第 22 章正式 28 子项题干未实收，28 项均为 NOT_RUN；RL-05 原样保持三端先发、苹果随后。
- Astra 只读安全复核：补强两条故障路径（先撤旧授权再做 Keychain 读取；删除失败仍尝试服务端撤销），两条新故障夹具所在 Mac 服务层步骤已通过，仍不替代真实服务联调。
- 首次 P9 烟测：iPhone 17 Pro 模拟器启动成功、截图显示主导航；iPad Pro (M5) 启动命令超时；修正后二次烟测封包时仍在跑，报告称会核对最终回执——取回时该回执尚未到。
- 交付 IPA：QFRemoteApple-unsigned.ipa 3,508,241 B／SHA e9ef2b04…，版本 3.0.0、构建号 1、最低 iOS/iPadOS 16.0；对应 Astra 二读后 P9 修正代码提交 63740b8c…、Mac CI 48752056736；无 embedded.mobileprovision 或 _CodeSignature 目录；真机 AltStore 识别和签名均 NOT_RUN。
- 未完成／未验证：原生认证/设备/权益/活动/积分/撤销接口契约、真实信令/会话授权、键鼠远端派发、VTB/Metal 真机质量、文件/剪贴板远端双向、iPad 外接屏/Pencil/PiP/两路真实会话、实际 Apple 账户/签名/真机安装/七天续签/生产发版/官网发布均未做；启动、帧率/延迟、内存、电量性能均 NOT_RUN。
- 诚实边界：独立开发分支候选，不批准、不合入、不部署、不签名、不动冻结 RC 和主分支；REL 0/5、3.0.0 NO-GO 不变。

## 取回时页面状态

- 页面一次打开、已登录（账号「清风（清风）」Plus）、无临时限制、刷新 0 次，未要求重新登录、无验证步骤；首次点击「老蒋」时浏览器工具曾报 site_in_use（另一浏览器占用该站点），第二次点击即成功进入，非页面故障。
- 活动面板：APPLE-WHOLE-P1P9 仍 Tracking（未变 Completed），面板说明逐字：「候选及报告全文已交付；仅等修正后最后一次 iPhone/iPad 模拟器烟测回执。」；详情仅列两项：Task started（Dec 11, 4:51 PM）与已完成步骤「已交付 P1–P9 源码、IPA 与报告全文」（Dec 11, 5:24 PM，说明「整体验收 PARTIAL；Astra 会话安全修正已入候选，未签名 IPA 已验真。」）；上一轮当前步骤「Astra 发现并补强两处会话安全边界」（5:15 PM）已不在详情列表中。
- APPLE-P0 仍 Completed；D123、D120、D122、D121、D119、MG-09 等均仍 Completed，无变化。另新增一条今日条目：「核对苹果候选最后一轮模拟器结果」，Completed · Created the 核对苹果候选最后一轮模拟器结果 scheduled task（后半截被截断，系老蒋自建的核对任务，本巡查不动）。
- 对话末尾：5:22 PM、5:24 PM 两条新消息均在「New messages」分隔线之后；未见 typing 气泡；页面顶部未见上一轮的「Using browser」字样，顶部中央为老蒋头像/名称及蓝色气泡「现在做的工作也启动」；输入框为空，Send 按钮灰色不可用。
- 本轮未发任何消息、未点上传、未撞限流（0 次）；两个附件各一次点击即下载成功。
- 队列复查（TZ=Asia/Shanghai find -newermt '2026-12-11 17:18'）：queue/ 与 results/ 无新文件；APPLE-P1～P9 已入 _superseded 不许再喂；D111 修正包仍只落队不喂、等父线定；无 D124 及以后新包。
- 待办：活动面板仍 Tracking、修正后最后一次 iPhone/iPad 模拟器烟测回执尚未到；下轮核查该回执是否到达（老蒋自建核对任务在跑），队列已空、老蒋交付后空闲，QUEUE_EMPTY_REPORTED＝否（本轮取回后尚未按第 5 步回报队列已空——因面板仍 Tracking 且有待定回执，先不报，等下轮确认回执/空闲状态后再定）。
