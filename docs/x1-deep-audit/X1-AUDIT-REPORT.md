# X1 深度全盘审核报告

登记号：QFR-300-X1-DEEP-AUDIT-20261212-001

补充范围修订 R1：按用户本轮补充加入§十～§十二；首版提交`f20e421ed3cdc0525e7abdc9cd428357ba8d7ede`及首版交付包原样保留，本修订不改变固定审核基线。

结论：**PARTIAL；基线已锁定，深度全盘独立验收未完成。3.0.0 NO-GO，REL 0/5 保持，生产 2.4.4 未访问。** 审核文书覆盖六类要求，不把文书完整性或文件身份通过当成产品全盘通过。

## §一 基线与可达性声明

固定三端底版：`d0a08ed3a70fccd26eb278b50bace4c266a77e1f`；只读核对，不改产品。当前分支快照见 evidence/ls-remote.txt 与 branch-inventory.json。苹果固定参考 `fa4e60a10ddb32ce42ff2b9b010768b1f48368f2`；当前实际 HEAD `f938fbd03b40d154f32170e757aa9034c1733d4f`，其合入 D01/D02/D03 的新增事实另记，不回写 P1–P9 历史成绩。main 仅登记，不作底版。

可达：本次 ZIP 全文、仓库对象、GitHub Actions 元数据、包内六件交付 ZIP 及日志。外包清单47/47、六内层清单分别135/1014/728/48/146/13项全部摘要一致。身份通过不等于历史结论重签。X1 任务书旧述“大交付 ZIP 不在包内”以本次总包实收为准；P1–P9、官网站树、D122/D125 完整复核包及父线本机路径仍不可达，逐项 NOT_VERIFIED。未使用索引冒充原件。

本项先行，只审当前冻结态和既有交付；**不包含 W7、B1、D2、A2 本轮新实现，不代替 X2 终审。** Linux 不可构建 Apple-only 代码；Apple 运行依据独立 CI，而非本机臆测。

## §二 代码核对

|分支|锁定 HEAD|相对底版变更文件数|独立 GitHub push CI 查询|已合入3.0|
|---|---|---:|---|---|
|3.0|`d0a08ed3a70fccd26eb278b50bace4c266a77e1f`|0|NOT_RUN（此 HEAD 无 push run）|是|
|ci/android-sdk-route|`1de358c1bc963acbace4bc7bf1b655a895197466`|102|NOT_RUN（此 HEAD 无 push run）|否|
|ci/apk-verify-20261116|`c8043d9cda6c752b920de43ffa7766b454fccbb4`|330|43861882783 success|否|
|ci/apk-verify-20261116-r2|`97f445a7cb180464fac7f30c297adbc1c1219686`|329|NOT_RUN（此 HEAD 无 push run）|否|
|ci/apple-ipa-packaging|`404a1d5221497c593441623ce0e83862aec77dd2`|137|NOT_RUN（此 HEAD 无 push run）|否|
|ci/apple-iphone-scaffold|`f938fbd03b40d154f32170e757aa9034c1733d4f`|133|48821897568 in_progress|否|
|ci/build-apk-windows|`b6272192043a56928e80c74478c73d1359194dd7`|535|NOT_RUN（此 HEAD 无 push run）|否|
|ci/mg09-rework4|`a609beb4797e1558a76009d67ab5a481afde3422`|22|NOT_RUN（此 HEAD 无 push run）|否|
|ci/p30-core16-fix|`c287ba48fe3a1b59d50a7f0847b1b009a68ef57e`|5|NOT_RUN（此 HEAD 无 push run）|否|
|ci/p36-swift-core-verification|`717cdf8ed40a5a878d26a337a31491c8073c5c12`|12|47642193627 success|否|
|ci/p38-remote-core-verification|`689824b48082d0770d618c7d25e2f5a07007b75e`|44|48349656244 success|否|
|ci/p47-d01-followup|`512946fe986f02702792e38f598c3432c8c960a1`|49|48794668985 success; 48786739516 success|否|
|ci/p47-iphone-real-wiring|`512946fe986f02702792e38f598c3432c8c960a1`|49|48794668985 success; 48786739516 success|否|
|ci/web-stage2-scope|`fca25fbf8f2444348229c03475dfb5d58323a564`|4|NOT_RUN（此 HEAD 无 push run）|否|
|main|`528c81804a88afd6b4b2635534421365623f66b1`|535|NOT_RUN（此 HEAD 无 push run）|否|

无 push run 只表示该事件查询无记录，不断言从未有 workflow_dispatch。Apple IPA 打包历史成绩见来源报告，未当成本 HEAD 的 push 成绩。所有分支全文件差异清单保存在 branch-inventory.json。

|端／范围|本次核对与结论|未证实边界|
|---|---|---|
|Windows|PARTIAL；版本3.0.0、Electron入口、打包清单和测试入口已实读。统一套件65脚本：59 PASS/3 FAIL/3 SKIP，exit1|lock-modal缺jsdom；portable缺7z；release-gate缺v4产物；三项SKIP是原runner行为，未改测试；未在Windows运行|
|Android|PARTIAL；Git树203文件，pubspec3.0.0+30000核对成立|当前环境无flutter/dart/sdkmanager，仅系统Java21，非指定Temurin17；A1远端文书报BLOCKED，原安装环境不可达；编译/模拟器 NOT_RUN|
|Web控制台|PARTIAL；带哈希入口、21具名处理器与范围包可定位；本次单测47项：46 PASS/1 FAIL，exit1|失败文件缺jsdom；43原型路径未提供，不能称21/43；真实后端端到端 NOT_RUN|
|Web官网|NOT_RUN／NOT_VERIFIED；仅B3报告全文，七路由129项是历史自报|站树、截图、下载产物和父线验收未收，不访问生产|
|Apple|PARTIAL；D01提交32945d8、382c750、512946f已祖先核对，f938fbd合入已证|独立CI48794668985双平台成功；48349656244成功；新48821897568尚in_progress，不签全绿；P1–P9原ZIP未收|
|MG-09|PARTIAL；补料1014/1014、候选a609beb身份可核|完整矩阵本次未复跑，留D2按冻结脚本执行；不预判正式PASS|

原始命令/退出码/stdout/stderr在 evidence/*/。积分本次11/11、exit0；不是完整计费或双余额验收。失败三个Windows脚本另做定点复跑并保留原输出。未改阈值、期望、历史成绩或测试。

## §三 界面核对

|端|目标分母|本次与同版设计逐项核对|未核对|结论|
|---|---:|---:|---:|---|
|Windows|44屏|0|44|NOT_RUN：缺具名清册／图板|
|Android|45屏|0|45|NOT_RUN：缺具名清册／图板|
|Web|43路由|0|43|NOT_RUN：21源码视图与43路由不可映射|
|Apple|26章|0|26章|NOT_RUN：设计底稿缺失；不能把章当屏数|

正本母图SHA `627441453dc1a71813bd82b0917f3f3d1db2e43c24f8b2af49168c5f49893e85`；1024透明图 `6ce743f4a9042b114eea67c38592d124ebc27c93b39db0855feefea1c6dbe3c0`，在P30B包实际找到并实算，不再仅前缀索引。

|端资产|身份／透明角实测|一致性结论|
|---|---|---|
|Win icon-1024；Android assets/icon|均SHA9bb7299e…，四角透明；同正本RGBA各1,004,208像素不同|FAIL：字节／全图像素不一致；核心环点专项尚未分割验证，不把全图差异直接称核心已改|
|Win512与ICO、Android各密度|哈希、尺寸、四角在icons.json|PARTIAL：透明角通过；无签定逐尺寸映射，核心形态NOT_VERIFIED|
|Web favicon|a2404f9a…，48px四角alpha255|FAIL：四角不透明|
|Apple普通／Pro1024|487aa339…／d9c3a4c2…，四角透明，固定与当前HEAD相同|PARTIAL：普通非正本同字节；Pro核心环点与各衍生尺寸逐像素NOT_VERIFIED|

未生成、编辑或替换任何图标。

## §四 流程核对

|环节|结论|证据及断点|
|---|---|---|
|注册|PARTIAL|license-core registerCheck/registerSuccess与试用发放代码可定位；未有隔离账号真实全链回执|
|激活|PARTIAL|activateKey/bindKey及现有license测试代码存在；未把旧绑定当作新W8实施|
|远控|PARTIAL|既有跨平台代码/CI在位；真实MC、真设备与授权撤销端到端未跑|
|计费|PARTIAL|points11项通过，orders代码在树；真实付费、双余额运行与退款均NOT_RUN|
|权益／Pro|PARTIAL|现行政策登记普通2+2/Pro UNLIMITED、2000积分7天、¥2/6/9.9/18；README仍有旧2+1，源码仍含旧grant先决，不判新合同已经全面实施|
|W8|NOT_RUN（延期）|冻结树含既有bind/rebind。未加W8新设备绑定流程；延期至3.x|
|删除／覆盖／API|PARTIAL|三旧裁决NOT_GRANTED保留；新任务仅授权隔离分支，X1不替W7验收。现有API generateKey仍要求muse.execute独立grant（lea-core1515起），与新裁决冲突|

## §五 五道发版门

|门|结论|依据|
|---|---|---|
|①复测全过|FAIL|本次Windows/Web失败及SKIP，Android未编译，完整运行验收0/60|
|②三端深审过|FAIL|设计全量对照缺正本，MG-09/MG-11及图标缺口未闭|
|③文案已点头|PARTIAL|D122、D125仍草案；P19候选未合入，缺有效最终确认|
|④站长点头|PARTIAL|按任务书“后续无需让我点头了”记录免再次请示；只是许可规则，不签最终产品与发版证据|
|⑤官网已就绪|FAIL|B3仅候选报告、未正式验收且17图位无实拍|

REL历史0/5保持；不能由某一免再次确认条款推导整体GO。

## §六 漂移复核

|路径|冻结树实测SHA-256|W6对照|
|---|---|---|
|server/ext/ai-config.json|fd78417403e8f0b914ede12a397c34eca506b59e362f70ca188639eb6d7c54aa|NOT_VERIFIED：无线上 270 件同版快照；不执行回滚|
|server/ext/license-pages.js|5c1b47a2988dbf6368bf64758c16fedfe2325e3ae865cf8c8c21fd52f3919aff|NOT_VERIFIED：无线上 270 件同版快照；不执行回滚|
|server/ext/orders-core.js|909201f1a954f014299dc171ac2bc4fc715a227823b0cf7c23d126cc9c968e28|NOT_VERIFIED：无线上 270 件同版快照；不执行回滚|
|server/ext/page.js|fc61832ccaa7cda25358bdb21fce2debf0ce726c2d1a81e6a0b4e353a68c56f8|NOT_VERIFIED：无线上 270 件同版快照；不执行回滚|
|server/ext/server.js|400b029b759161df623aa9aa3cb669f92aecd38997b1b2b3681d5d6e47087c19|NOT_VERIFIED：无线上 270 件同版快照；不执行回滚|
|server/friends/server.js|309cd9540a5651a03c638e2bff4e446cceeac8fa2aebba665e52c92e5a2908b0|NOT_VERIFIED：无线上 270 件同版快照；不执行回滚|
|server/nginx/qfremote-proxy|22eaff848f659bcd9ac6813997a130d6b1b303403ff32a959b904aab4913c609|NOT_VERIFIED：无线上 270 件同版快照；不执行回滚|
|server/webapp/app.js|不存在；带哈希 app-7005a01d.js 另列，未擅自映射|NOT_VERIFIED：无线上 270 件同版快照；不执行回滚|

W6旧BLOCKED包和补交MANIFEST均真实实收；未收到补料后的续交。8/270是历史核对分母，本次没有线上270件可比原件，不能声称8件差异已恢复。依现行裁决不做任何线上回滚，亦不制作回滚材料。

## §七 缺口清单

|ID|事项|状态|卡点|下一步|
|---|---|---|---|---|
|G01|MG-09|OPEN|补料 1014/1014 身份成立，历史完整矩阵日志已收；本次尚未独立复跑、D2 尚未施工|D2 重跑原测试，独立复核后终判|
|G02|MG-11／MG-10／MG-12|OPEN|无整组合入树、整组回滚实测及新独立签认|父线执行 D3；MERGE HOLD|
|G03|九项前置 0/9|OPEN|D125 §四九项均未满足；未收到新权威证据|逐项补原态物证与签认，独立复核|
|G04|九项复交条件 0/9|OPEN|D122 九项重送全 OPEN|补齐正式双稿、B 原件、R01、六问等再复核|
|G05|运行验收 0/60|OPEN|无 60 项受控运行原始记录|执行获准的受控验收，逐项留痕|
|G06|16px core-16 FAIL|OPEN|历史失败保留；D6 候选分支 c287ba48 未合入，正式改判及 32px+ 证据未齐|父线验真 D6 后登记；不改历史 FAIL|
|G07|D122-F01|OPEN|缺冻结后真原队列、副本、时间、stdout/stderr/rc 与最终包完整绑定|取回生产者原始回执后复核|
|G08|D122-F02|OPEN|精确命中分母、退役例与输入指纹／原跑仍混淆|按实收 23/24 重建逐例绑定记录|
|G09|D122-F03|OPEN|附表漏 28→29、错收 13→14，+139/-36 与净增混用|修订设计文书并独立差分核对|
|G10|D122-F04|OPEN|错帧、LF、压行与真实历史包链缺失|逐条修订 00/04 引用和帧号|
|G11|D122-F05|OPEN|两个生产者目录硬编码；本包原样运行路径失败|补可控入口、实收映射及独立复跑|
|G12|D122-F06|OPEN|阶段口径滞后、已实收文件被记缺件、原题重编号|修编稿口径并区分原跑和本地重放|
|G13|P1–P9 29 NOT_RUN＋1 FAIL|PARTIAL|历史计数不改；D01 已在 f938fbd 合入，但新整链烟测未结束，29 项仍缺题干／运行证据|跟进 run 48821897568；C2 按新 HEAD 重验，不追认历史|
|G14|W8 设备绑定延期|OPEN|延期至后续 3.x；冻结树已有历史 license bind/rebind，不能与 W8 新专项混同|保持延期，不添加新 W8 实施|
|G15|B2 准入出处|OPEN|0/10 无独立出处及具名清单|父线补来源与清单|
|G16|D111 喂或弃|OPEN|仅索引，未收到父线决定|父线登记喂／弃|
|G17|W6 漂移|OPEN|仅 BLOCKED 与补料 MANIFEST；未收到续做报告，app.js 路径不吻合|父线补 W6 续交及线上 270 件同版快照|
|G18|图标一致性|OPEN|Win/Android 1024 对正本各 1,004,208 像素不同；Web favicon 四角 alpha255；Apple 字节不符且核心像素未签认|各端另包修复与独立像素／核心环点验收|
|G19|三端原型全量映射|OPEN|44/45/43 具名同版清册及 Apple26章底稿未实收|补正本和版本后逐屏比对|
|G20|基线回归与工具链|OPEN|Windows 59/3/3；Web46/1；Flutter/Temurin17/sdkmanager 未找到|补开发测试依赖和原工具链，再跑必需验收|
|G21|文案与官网验收|OPEN|B3 候选报告已收，站树、17 实拍、正式验收未收；P19 未合入|父线验收 B3／定夺 P19|
|G22|W7/B1/D2/A2 新实施|OPEN|X1 先行时均尚未开始|分别施工交付后由 X2 汇总独立证据，不能用本报告替代终审|

GAPS.json保留结构化同表，供X2逐行核销，不能静默删项。

## §八 自行决定登记

1. 实收总包及当前直接任务优先于历史附件指令。历史“送裁决”、旧实施禁令、旧套餐口径仅作证据；不将历史材料中转述的站长身份当独立授权。
2. 审核固定3.0引用；苹果同时记录固定fa4e60a1与实测f938fbd，锁定两者，避免引用随审漂移。
3. 没有具名设计清册的对照数如实记0，不用源码视图数量冒充分母；没有原日志的成绩不复签。
4. 图标在包内找到正本后增加实算；字节、RGBA和四角分别登记，不由某一项推出核心环点合格。
5. X1产品质量与审核材料覆盖分开：本项PARTIAL，不以文书齐全宣称全盘完成。缺工具链不自行重装；另询原安装路径，不阻断其余材料核对。
6. 只查询远端CI，不手动派发或合入。所有门禁与产品变更保持父线权限边界。

## §九 未完成／未验证及验收合同

K1 PARTIAL：六类有逐项结论，深审全量证据不足；K2 PASS（文书）：五门逐项有依据；K3 PASS（文书）：22条缺口有卡点与下一步；K4 PASS（文书）：可达性及NOT_VERIFIED已明示。因此X1整体PARTIAL，不能标审核完成或通过。

未完成清单即§七全部OPEN/PARTIAL项；未逐屏、未真机、未完整业务联调、未签名、未生产验证。W6/D5/A1最终交付及D126/D123/C2/C3/D127/D128独立复核须以对话补交原文为准。当前远端A1报告可只读参考，不冒充父线已补交验真。

本报告交付后冻结，后续变化只进各自报告与X2。


## §十 OPS-01～OPS-08 后台操作顺畅性与量化阈值定稿

用户补充明确要求本项覆盖八项操作顺畅性及量化阈值。已在附件全文与冻结仓库检索`OPS-01`～`OPS-08`，没有收到八项原题、既定性能阈值或绑定版本的原始矩阵。以下是本轮**自行决定的验收合同定稿**：保留用户指定八个编号，为本轮后续验收给出具体业务含义与阈值；不声称恢复了历史题干，不将性能合同定稿等同运行验收通过。若父线存在同名原合同，应逐条对账，不能默认为相同。

测量条件定稿：隔离副本＋合成数据；固定构建SHA、浏览器版本、硬件和网络；桌面1440×900、移动390×844，浅深主题均执行。每场景预热5次后独立冷／热各50次（共100样本），单次真实操作到可见正确结果用同一单调时钟计时，p95采用排序后第ceil(0.95*n)个值。样本不足、不完整计时或缺原始记录不得PASS。所有权限拒绝、回执正确性、跨账号隔离及控制台异常均按100%或零容忍，不用性能均值冲抵。禁止以Mock耗时或服务端函数耗时代替用户实际操作耗时。

|编号|本轮定稿业务范围|量化阈值／正确性出口|本次实跑|
|---|---|---|---|
|OPS-01|站长合法进入后台、登录失效与角色隔离|点击后100ms内出现受理反馈；登录已有效时主界面p95≤2s、冷进入≤3s；普通管理员／客服／AI/API拒绝率100%，敏感数据泄漏0|NOT_RUN：没有可授权隔离管理会话与真实浏览器后台样本|
|OPS-02|账号列表、检索、筛选、分页与空态|1000合成账号，查询结果p95≤2s；分页/总数/筛选准确率100%；重复记录0、默认首页冒充目标页0|NOT_RUN：仅源码和现有测试，无此矩阵原始计时|
|OPS-03|账号详情及会员、设备、订单、处罚跨模块只读|首个状态反馈≤100ms；聚合详情p95≤3s；来源不可用须明确失败，伪造0/空成功0；目标串号0|NOT_RUN：跨服务隔离依赖未备齐|
|OPS-04|危险操作影响预检、确认与取消|预检p95≤3s；稳定ID、版本、5分钟预检时效、二次账号名与近期身份核验100%；过期/目标变化100%拒绝；取消副作用0|NOT_RUN：X1不实施；W7模块夹具不等于真实后台验收|
|OPS-05|允许的管理写入与异步任务受理|点击反馈≤100ms；唯一任务受理p95≤1s，需跨域同步确认的最终结果允许p95≤8s且显示处理中；无最终回执不显示成功；每次有效操作仅1次业务效果|NOT_RUN：无受控后台实操；长任务不能靠延长阈值假完成|
|OPS-06|进度、失败、重试与完成回执|轮询间隔≤2s；权威状态变化后≤3s显示；成功/失败/部分失败分账100%；缺回执假成功0；超时后保留任务ID与可查询状态|NOT_RUN：没有绑定同一最终候选的完整任务时间线|
|OPS-07|重复提交、并发与恢复后的顺畅性|同幂等键20并发/每类3轮；业务效果恰1；回执目标一致100%；刷新/服务重启后任务可查100%；旧授权复活0、他人数据改动0|NOT_RUN：缺完整后台/权威事务集成；模块测试不能替代|
|OPS-08|导航、返回、键盘、移动布局与异常恢复|连续100次路由切换：错页/白屏/未捕获异常0；可操作控件高度≥44px，键盘可达100%；每次恢复p95≤2s；失败有可读回执100%|NOT_RUN：缺最终界面清册及真实浏览器完整矩阵|

定稿结论PASS（合同文书）；实际OPS验收0/8，八项均NOT_RUN。上述数值是本轮明确选定的后续验收门槛，不是已测性能结果，未改任何既有测试期望或旧阈值。

## §十一 Windows 3.0.0 打包画像逐项核对

依据固定底版`windows/tools/release-gate.js`、`build-installer.sh`、两份installer.nsi、package.json、build-info.json和构建风味检查。**只核对3.0.0，不用2.4.4线上安装包替代。** 本机已实跑原release-gate，exit1：5项PASS、6项FAIL、1项WARN（stdout逐行与JSON均在evidence/supplement/packaging-gate）；production风味检查exit0。以下将源码规则和产物实测明确分开。

|项|冻结画像/期望|本次实测|结论|
|---|---|---|---|
|WP-01版本|package/build-info均3.0.0|两者实算读取均3.0.0|PASS（源码元数据）|
|WP-02内外安装器版本|两份VIProductVersion=3.0.0.0，BUILD_VERSION默认3.0.0|正则及源码逐行一致|PASS（源码）|
|WP-03编译器|makensis v3.09-4；原脚本正则实际接受任意v3.09前缀|PATH无makensis，未编译；原正则未严格钉死-4需另核|FAIL（环境前置）；精确版本NOT_RUN|
|WP-04内层PE画像|QFRSetupAdmin.exe为PE32+ x86-64，amd64-unicode|实际产物不存在；脚本带Target amd64-unicode|FAIL（实物缺失）|
|WP-05外层PE画像|QFRemote-Setup-v3.0.0.exe同上，外层user/内层admin|源码执行级别可核，实际产物不存在|PARTIAL／实物FAIL|
|WP-06插件|nsis7z.dll=543232B，SHA3136e5bf77a6094c43639ad6667740bb35dbaffda88cb263ae982829713fa19c|插件实物未收；规则在原脚本|FAIL（缺件，不冒称哈希已核）|
|WP-07压缩|app.7z非固实、BCJ＋LZMA2:20、7z t exit0|app.7z、7z均不存在|FAIL／NOT_RUN|
|WP-08payload清单|gen_file_manifest.py --check逐文件零缺失/零错SHA|payload目录不存在，原门明确报错|FAIL|
|WP-09时间戳|stage-asar-unpacked.py采用shutil.copy2|源文件包含copy2|PASS（静态；产物时间戳未验）|
|WP-10PE文件版本|内层/外层/payload QFRemote.exe均3.0.0.0|缺PE和pefile；原脚本WARN跳过|NOT_RUN，不将WARN当发版通过|
|WP-11编译日志|内外均有writing output (amd64-unicode)|日志未收，未传可选日志参数|NOT_RUN；原脚本不强制该参数，需父线完整取证|
|WP-12发布元数据|release.json版本/文件名/URL/字节/SHA一致，有效离线签名和当前key_id|未收本轮EXE/APK/release.json/公钥；未执行签名|NOT_RUN；不能通过省略可选参数认定合格|
|WP-13生产构建风味|production、TEST_CLIENT_SHA256空、无环境变量TEST身份旁路、PREVIEW隔离|原check-build-flavor逐项9条检查通过，exit0|PASS（源码配置）|
|WP-14便携版|清单与payload一致、install-mode.txt、README及ZIP校验|原portable套件3PASS/6FAIL，缺7z，未得合法便携产物|FAIL|
|WP-15构建物与签名凭据|3.0.0正式安装/升级/卸载与签名验真|未构建、未Windows真机运行、未正式签名；无凭据进入本包|NOT_RUN；归父线签名与发布|

打包画像整体FAIL／缺实物。源码版本一致不能替代本轮安装器实物。补件后的复跑须使用同一3.0.0构建、内外层EXE、插件、app.7z、payload、日志及release.json，另核原门可选参数与精确版本的覆盖局限，不放宽阈值、不据局部绿灯判GO。

## §十二 补充缺口与MG-09证据等级

- G23 OPS-01～OPS-08：OPEN。量化合同已定稿，运行验收0/8；下一步按§十在隔离后台逐项执行，保留样本、HTTP/UI回执与SHA绑定。未收到历史原题时继续注明本轮定义，父线有原题须对账。
- G24 Windows3.0.0打包画像：OPEN。版本/风味/复制方式静态通过，完整门exit1，实物/插件/编译器缺失；父线备齐同版产物再复跑画像和真实安装回归。
- MG-09补料41条命令：**父线只验文件身份与结果原文，未逐条复跑。** 1014/1014只能证明实收内容身份；原文的GAP-D35/35×2等执行数字是交付自报。X1没有独立复跑41条，不记为父线已证实，也不作正式PASS改判。D2/X2执行数字仅以本轮复跑原始记录及独立复核为准；已收日志、实际复跑与父线身份验真分列。

本补充不启动Windows重打包、不触碰冻结底版、不把W7实现加入X1被审基线。
