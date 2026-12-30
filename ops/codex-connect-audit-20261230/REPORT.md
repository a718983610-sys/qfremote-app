<!-- collect-evidence.py uses this template to regenerate REPORT.md. -->
# QFRemote 连接与通道一致性审计

候选分支：candidate/codex-connect-audit-20261230。基线为开始施工时的 origin/main，886c7bd89224dfbdf2e7e8775350e16af2ccb439。共 27 个提交，其中 26 个问题各一个修复提交，另一个提交保存审计、测试夹具和证据。未合 main、未部署、未开启注销执行开关。

本次修复 26 个可复现问题；最终实测 217 个测试项通过，另有 2 个实际执行但仍不满足产品口径的 TODO。剩余 6 个设计／集成缺口见下文。不能据此宣称真实宿主、快速视频、四端自动更新已经端到端通过。

## 实测范围与计数

运行了仓库真实 SPA、真实扩展 HTTP 路由、两个只读网关的会话资源代码、Windows 看护代码，以及从 Android main.dart 原样提取的方法。Android 方法由真实 Dart SDK 执行，框架、计时器和 WebView 端口在测试中提供最小适配。浏览器用本机 Chromium。

浏览器场景使用本目录 fixtures/engine.cjs：它是拥有者可控的回环 HTTP／WebSocket 宿主模拟器，不是 MeshCentral、QFCore、Windows 宿主、视频编码器或正式身份签发者。模拟器的“输入收到”不能证明宿主执行。网关测试注入已经授权的测试端口；生产没有增加临时授权源。

参考阅读了 bot-verify、delete-audit、growth-audit 三条候选分支的报告和相关实现；没有以它们为基线、没有整体合入或挑入它们的提交。测试使用的共享 Dart 可执行文件和 npm 缓存不属于候选分支代码。

| 最终测试组 | 通过数 | 证据 |
| --- | ---: | --- |
| 本次 26 个修复的复现测试 | 85 | evidence/final-node.tap；每件原始红／绿日志在 evidence/verification/ |
| 原有网页单测 | 51 | 与上组一次执行，合计应为 136／136 |
| 原有网页 Chromium 交互测试 | 37 | evidence/web-browser-final.out；单 worker、60 秒测试预算 |
| 新增浏览器连接矩阵 | 9 | evidence/matrix-browser-final.out |
| 权益、权限、配置、组件能力合同测试 | 13 | evidence/audit-contracts.tap，另外 2 个 TODO 不计通过 |
| 扩展服务缺配置、坏文件、缺组件 HTTP 测试 | 7 | evidence/audit-http.tap |
| 原有 Windows 模块 8 组、USH 原生解析器 1 组、显式初始化测试许可后的服务端 2 组 | 11 | evidence/audit-regressions.tap |
| 原有 points、permission-settings、lock-bridge、lock-envelope | 4 | evidence/final-server.tap |
| 合计 | 217 | evidence/test-summary.json |

按 Node 测试项和 Playwright 测试项计数。Dart 包装测试中的内部场景、Windows 脚本中的内部断言、USH 输出的内部断言不再重复加数。逐提交父版／挑入／回滚复验和重复跑同一组测试也不累加。

未运行 Flutter APK 构建、真实 Android WebView／触控、Electron BrowserWindow 测试、Windows 宿主实际键鼠／剪贴板／截图、真实视频编码链和正式发布安装。本机没有 Flutter CLI；尝试官方 SDK 元数据源返回 404、备用源超时，未取得可执行 SDK。实际可执行工具见 evidence/runtime-capabilities.json；这些没有写成通过。USH 的 Linux 编译运行仅覆盖 JSON／命令格式解析，不证明 Windows UIA、管道或屏幕采集有效。

## 逐情形结论

“模拟通过”表示上述受控浏览器／传输夹具通过；真实宿主交付仍受 G6 限制。“设计缺口”有实际能力探测或失败合同断言支持，不算产品通过。

| 用户要求的情形 | 实测与结果 | 结论 |
| --- | --- | --- |
| 冷开连接 | Chromium 冷开实际 SPA，另执行真实设备列表的连接按钮，未出现配对／额外对话框；presence 始终返回 STALE，仍挂载原设备、建立传输并观察绘制；无需配对码 | 复现健康门并修复 F01／F02，模拟通过 |
| 热开连接 | 保留预热框再打开，核对精确 node ID，观察连接完成 | 模拟通过；F06 拒绝错帧，F11 固定刷新目标 |
| 设备离线 | 断开模拟宿主；页面保持连接意图，不伪报已连接；恢复上线后自动接原设备 | F03／F04／F15／F22 修复后模拟通过 |
| 设备刚上线 | 离线打开后再上线，受控浏览器自动建立到 device-A 的连接 | 模拟通过 |
| 同账号两台手机连同一电脑 | 两个独立移动浏览器上下文；真实 HTTP 只读网关也同时开启同账号两条流 | F17 修复账号级占锁后通过；真机见 G6 |
| 网络闪断 | 关闭活动 WebSocket，等待实际 lost 再等待 connected；保留原 node ID | 模拟通过 |
| 服务端重启 | 真正停止并重新启动回环测试服务进程；先等 lost，再验证新进程连接、原设备与独立重连计时 | 模拟通过；不等于正式扩展服务／MeshCentral 重启验收 |
| 宿主进程重启 | 已执行模拟宿主离线／上线和独立资源重建；真实 Windows 宿主及 QFCore worker 无可运行的交付环境 | 设计／集成缺口 G6，真实宿主重启未跑 |
| 长时间挂机恢复 | 网页状态机推进到一小时，仍向原设备重试；Chromium 调度时钟推进一小时后恢复；手机恢复循环各推进 100 次 | F03／F04／F15／F22 修复后通过；不是物理挂机一小时实测 |
| 主动断开 | teardown 后继续推进旧回调和时钟；Chromium 观察超过一个重试周期；原生看护捕获明确断开意图 | F09／F18 修复后通过，不自动重连 |
| 重连不串设备 | 相似 ID、URL 片段、重复 node 参数、错误源、旧 currentNode／redirector、编码 ID、名称被另一设备占用逐一执行 | F05／F06／F11／F12／F19／F25 修复后通过 |
| 两会话关一留一 | A 关闭后 B 收到下一次画面绘制并能继续提交输入；只读 HTTP 资源 A 只关闭一次、B 持续输出下一帧 | F17 修复后通过 |
| 两会话键鼠控制权协调 | 已执行失去控制权、旧通道／旧代次的待发触控取消测试；缺少宿主控制权序号及交接协议，不能证明完整交接不丢不重 | 局部修复 F07；完整协调为 G3 |
| Pro 询问视频／快照 | 对真实 openSession 调用设置有效服务端权益投影，询问次数仍为 0；TODO 实际红灯保留 | 设计／集成缺口 G1 |
| 普通会员直接快照 | 普通会员实际入口未出现选择；服务端权益合同返回 snapshot；图片绘制夹具可控 | 合同／模拟通过，未把图片流冒称视频 |
| Pro 到期降回快照 | 服务端权益判定在到期前 1 秒、恰好到期、到期后 1 秒执行；到期返回 snapshot，原基本 API 密钥仍有效 | 权益层通过；真实视频迁移为 G1 |
| 续费恢复视频 | 新权益重新签发后 fast 资格恢复；不把资格恢复写成视频已连接 | 资格层通过；真实视频建立为 G1 |
| 通道切换中断后的恢复 | 固定 ID 的终端／文件形态刷新已测；视频／快照切换没有真实适配器及恢复句柄 | F11 局部通过；视频切换 G1 |
| 键盘与鼠标 | 在同一模拟快照会话通过 WebSocket 实际记录键盘与鼠标输入，验证只发往原 node | 模拟通过；真宿主执行 G2／G6 |
| 只看／输入权限一致性 | stopInput=true 时实际文字发送不得调用引擎；默认未设置只看时照常提交，无健康或回执前置 | F26 修复后通过；与鼠标、触控保持既有权限一致 |
| 触控 | 实际触摸事件产生一组 DOWN／UP；断开、换通道、换设备、换代次、撤销控制权后，延迟触控不再发出 | F07 修复后通过 |
| 剪贴板 | 实测读取、写入、输入提交；旧会话的异步读取不能打到新会话；引擎明确 false 传回失败 | F12／F14 修复后通过 |
| 输入排队及重复提交 | 待发触控和迟到剪贴板的本地队列已测，不自动重放到新会话；宿主缺少操作 ID 去重账和结果接口 | 局部通过；完整幂等、重复提交和超时结果查询 G2 |
| 输入超时后查询 | 实际加载 receipt/session 组合模块得到 PRODUCT_SESSION_MISSING；默认产品 session 路由实际返回 503 | 设计／集成缺口 G2／G6，没有假造结果查询 |
| 视频流与快照流的输入一致性 | 快照夹具已执行键盘／鼠标／触控／剪贴板；没有真实快速视频端口可执行同组对照 | 快照模拟通过；视频侧 G1／G2／G6 |
| 宿主没有回执 | 显示“已提交输入；宿主未提供执行回执”，测量字段 hostReceipt=unavailable、inputEchoMs=null | F10／F13 修复后通过，不报已执行 |
| 健康／新鲜度／过期／回执门 | 仓库全文扫描后，对实际入口分组执行，见下表；手机外层状态灯、冷启和整页重试也进行了执行测试 | F01／F02／F03／F04／F15／F16／F21／F22／F23 修复；认证租约缺口见 G4 |
| 状态文件损坏 | 坏 JSON、缺 rows、错容器、坏记录、重复记录、无设备归属记录均拒绝；许可坏文件拒绝启动，权限坏文件拒绝写入 | F20 修复后通过，原字节保留 |
| 通道组件缺失 | 缺只读 worker 立即失败；真实扩展 qfcore 目录／session／view／native／native-login 缺配置均返回 503；请求不含 connected=true | 诚实失败通过；补齐组件 G6 |
| 配置缺项或错误 | native 配置坏 JSON 不构造 issuer、不写回源文件；默认未配置保持不可用 | 诚实失败通过 |
| 子系统暂时不可用 | presence 不可用不拦正常会话；引擎明确拒绝提交时不转换成 true；整页重试不再等待 health 成功 | F01／F14／F21／F22 通过；权威身份源不可用仍诚实拒绝 G4 |
| 新版实时更新 | 真实 Android decideUpdate 对运行中新版返回 remind，TODO 实际失败；现有 Windows 是启动门＋运行中提醒 | 设计／集成缺口 G5，未声称自动更新已完成 |

## 修复清单与逐件复现

每件提交同时包含复现测试与修复。复现测试先在父版本运行出现业务断言红灯，再在修复版本运行绿灯。最终审计还把每件独立挑到基线，并逐件从候选实现头回滚。测试环境缺依赖、测试夹具编译失败或没运行不被当成有效复现；F08 则是在执行真实产品探针时断言其语法有效，父版探针本身的语法错误属于已复现产品缺陷。

| 问题 | 复现与修复 | 父版失败／修复通过 | 独立提交 |
| --- | --- | ---: | --- |
| F01 网页 presence 预检把正常连接挡在门外 | STALE／OFFLINE／探针失败和永不返回均先复现；改为并行观察，重试入口同样不等待。 [测试](../../server/ext/test-connect-presence.cjs) | 7／7 | bd63c5125923 |
| F02 手机 presence 预检阻断挂载，并用探活时钟清登录快照 | 执行原样 _runPreflight，覆盖失败分类与迟到的另一设备结果；只记录观察。 [测试](../../server/ext/test-connect-mobile-presence.cjs) | 1／1 | 8a5d8974879d |
| F03 网页阶段、总时长和丢线预算耗尽后永久停止 | 各阶段和一小时后继续接原设备；退出取消旧定时器。 [测试](../../server/ext/test-connect-reconnect.cjs) | 7／7 | 2ff3e5a49403 |
| F04 手机阶段预算及看护迟到判断终止连接 | 执行实际 tick 和 connecting-stuck 回调；长等待保持意图。 [测试](../../server/ext/test-connect-mobile-timeout.cjs) | 2／2 | 028d47cac4b6 |
| F05 手机旧 WebView／旧尝试的读数污染新会话 | 用延迟 Future 复现设备、控制器、同毫秒新尝试及断开变化。 [测试](../../server/ext/test-connect-mobile-observer.cjs) | 1／1 | d4d75bb7c89a |
| F06 模糊 URL 与旧 redirector 导致连接／输入串设备 | 逐个执行前缀相似、片段诱饵、重复参数、错误源、旧通道及编码 ID。 [测试](../../server/ext/test-connect-target.cjs) | 7／8 | c00dc2e30f37 |
| F07 延迟触控在断开、换通道或失去控制权后仍发送 | 实际触摸事件和待发定时器；仅原代次、原输入通道、仍有用户控制权才发送。 [测试](../../server/ext/test-connect-gesture.cjs) | 5／6 | 65d72682064c |
| F08 Android 注入探针有语法错误且读错全局别名 | 执行原脚本，而非只查字符串；修复语法并读取真实词法 Sess／QF_PRE。 [测试](../../server/ext/test-connect-mobile-probe.cjs) | 3／3 | c280e0a4b297 |
| F09 Windows 看护按全页按钮文字选目标且不守断开／视图生命周期 | 真实看护代码执行，固定 sessionCtx、丢弃迟到视图结果、支持 stop 后重新 start。 [测试](../../server/ext/test-connect-watchdog.cjs) | 6／6 | 2eff4f750013 |
| F10 画布尺寸冒充就绪，连接计时漏开销并被重连覆盖 | 执行真实 drawImage 观察和 setConnected／setLost；连接、首绘、重连分别记录，回执未知。 [测试](../../server/ext/test-connect-measurements.cjs) | 4／4 | 4057b54888d1 |
| F11 会话 URL 用可变设备名，刷新可解析到另一台，形态也丢失 | 持久化明确 ID＋形态，跨端解析编码 ID；重复 render 不拆活动帧。 [测试](../../server/ext/test-connect-route.cjs) | 5／5 | be400e61ca9c |
| F12 旧会话异步读取剪贴板会输入到新会话 | 读取开始后替换设备／代次，旧值不得发送。 [测试](../../server/ext/test-connect-paste.cjs) | 1／1 | d7ec83322d0d |
| F13 仅本地提交却提示已粘贴到电脑 | 实际按钮回调执行，缺宿主回执时提示提交且未确认执行。 [测试](../../server/ext/test-connect-input-status.cjs) | 1／1 | 0fa029f8da95 |
| F14 引擎明确返回 false 被包装成 true | 实际输入／剪贴板钩子拒绝，失败必须原样传回。 [测试](../../server/ext/test-connect-engine-failure.cjs) | 1／1 | 3e8863769065 |
| F15 保活策略因目录暂缺或重试五次就忘记原设备 | 模拟从零到十万次，仍带原设备等待；目录提示不代替撤权。 [测试](../../server/ext/test-connect-keepalive.cjs) | 2／3 | f7e77ed38151 |
| F16 客户端健康／过期提示头否定独立验证的身份 | 真实 HTTP signin-status；忽略提示仍验证凭据、Origin 和权威身份。 [测试](../../server/ext/test-connect-gateway-hints.cjs) | 1／2 | e1bc66f84d94 |
| F17 只读网关按账号占锁，第二个查看会话返回 503 | 真实 HTTP 双流及原生资源循环；每会话独立槽位，关 A 不影响 B。 [测试](../../server/ext/test-connect-streams.cjs) | 3／3 | e02f05b108e7 |
| F18 Android 看护被页面断线文字／重试诱饵误导 | 执行实际注入脚本；只驱动本页仍活动的原设备连接。 [测试](../../server/ext/test-connect-mobile-watchdog.cjs) | 3／3 | 4d3084ae36b2 |
| F19 Android 阶段消息能替换原 node ID 或从旧控制器推进状态 | 执行实际 handler；设备匹配且来自当前控制器的结构化消息才作观察。 [测试](../../server/ext/test-connect-mobile-stage.cjs) | 1／1 | 39de7dbe521d |
| F20 API 绑定台账坏结构被静默当空／跳过，后续可覆盖 | 启动加载坏 JSON、结构、坏行、重复行、无归属记录时拒绝；保留原字节。 [测试](../../server/ext/test-connect-key-state.cjs) | 5／7 | f425762d2b2d |
| F21 手机状态灯连续失败会盖住正常页面 | 连接前、连接中、已连接各失败 100 次，保持页面可用，只更新状态灯。 [测试](../../server/ext/test-connect-mobile-health.cjs) | 1／1 | 4c29df03066f |
| F22 手机整页恢复依赖健康成功且十次后停止 | 探活成功／失败各推进 100 轮仍重试原页，退出即停；无健康前置。 [测试](../../server/ext/test-connect-mobile-page-retry.cjs) | 1／1 | 05e7f1b7bfcb |
| F23 手机冷启 15 秒未收到回调就阻断页面 | 实际冷启看护回调只留诊断，真实网络错误仍进入恢复。 [测试](../../server/ext/test-connect-mobile-boot.cjs) | 1／1 | 243c2e10fc1d |
| F24 审计到的会话及手机壳控件仍为蓝色 | Chromium 计算手机／桌面样式、Pro 黑金与过期灰度；真实原生 palette getter 数值也执行。 [测试](../../server/ext/test-connect-palette.cjs) | 4／4 | 5da0762e3af4 |
| F25 终端输入只验证本地文本框，未绑定原设备和真实终端通道 | 执行实际 sendTermText：旧设备、错文档和关闭通道不能插入；原设备在线仍可输入。 [测试](../../server/ext/test-connect-terminal-target.cjs) | 3／4 | a530ce2ecf13 |
| F26 文字输入绕过已有只看标记，与鼠标和触控权限不一致 | 实际 sendDeskText 在 stopInput=true 时不得发送；未设置只看时默认输入仍通过，不需要健康样本或宿主回执。 [测试](../../server/ext/test-connect-text-permission.cjs) | 1／2 | c41114d76f41 |

逐件命令使用 verify-commits.py；它只创建并删除自己生成的临时 worktree，不在工作分支上 reset／revert。--only F06 可以单跑一件。测试依赖 jsdom、Playwright 和 Dart SDK；原仓库 webapp/tests/package-lock.json 可在仓库外安装依赖，不必改正式依赖清单。

~~~bash
python3 ops/codex-connect-audit-20261230/verify-commits.py \
  --deps /path/to/node_modules \
  --dart /path/to/dart \
  --output /path/to/owned-verification-output
~~~

实现选择：保留既有重连节流与有界退避，取消总次数／总时长终止，不以探活结果准入；同源与精确 ID 检查用于防串设备。保留既有全局工作资源容量，改为按会话释放；文件损坏拒绝自动置空；未确认的旧动作不盲重放，宿主协调与幂等仍需 G2／G3 接口。

evidence/checks.json 固定每件提交与测试路径。evidence/verification/checks-result.json 保存父版红灯、修复绿灯、单件挑入绿灯、单件回滚后复现、其余修复仍绿以及验证所用实现头。报告提交只加入证据与测试工具，不修改实现。

## 门判定路径清单

全文原始命中在 evidence/gate-search.out，包含注释、日志、测试和非连接业务，不把命中数当成功数。下面覆盖扫描后识别的连接／画面／输入实际判定路径。

| 路径／判定 | 执行证据与处理 |
| --- | --- |
| SPA buildSessionFrame、retryFromMaskInner 的 presence | F01：STALE、OFFLINE、AUTH、TIMEOUT、永不返回和迟到结果均不阻止挂载 |
| Android _runPreflight 的 fresh／serverTime／超时 | F02：并行观察；不弹健康阻断卡，不用探活时间删除有效登录快照 |
| SPA startSentinel、failStage 的阶段预算、总预算和丢线预算 | F03：等待与重建继续，目标不变，明确退出才停止 |
| Android _sessionTick 的阶段／总时长及看护 connecting-stuck | F04：实际方法及实际回调执行，超预算不终止连接 |
| Android _runProbe 状态灯连续失败 | F21：空闲页、连接中、已连接三个状态各失败 100 次，不覆盖页面 |
| Android _scheduleOfflineRetry 的探活前置与十次上限 | F22：探活成功／失败各 100 次，仍重载原页；退出后取消 |
| Android 冷启 15 秒无 load-stop | F23：只记录诊断，不以回调迟到覆盖可用页面；实际主框网络错误仍走恢复 |
| Windows／Android 看护按页面文字猜按钮 | F09／F18：改用当前原设备意图及已有连接驱动；迟到视图不能点别的设备 |
| web-keepalive-policy 目录缺失与重试耗尽 | F15：目录观察不当作撤权，离线仍等待；明确退出及真实授权限制保留 |
| 网关 x-qfr-keepalive-* 客户端提示 | F16：健康提示不能否定或授予权限；仍要求真实凭据和可信 Origin |
| 精确 frame URL、currentNode、redirector、控制权标志 | F06／F07／F26：这些是目标归属与用户控制权绑定，非健康门；无画面新鲜度／回执前置 |
| permission-settings defaults／allows／持久设置 | 合同测试：六项默认全开，关闭 input 不关闭 screen；坏文件拒写。凭据和归属仍检查 |
| fast-lane-gate 的 Pro、撤销和权益票期限 | 合同测试：只影响 fast 资格；到期 fallback=snapshot，基本 API 密钥仍可验证 |
| quality-core 的 EWMA、升档健康条件与 ACK；idr-core 的序号／限流 | 原始路径扫描及接线检查：用于画质决策／关键帧请求，不接入本次 SPA 键鼠准入；真实编码器执行仍是 G1，不能据此宣称视频通过 |
| native 网关／authority-boundary／license-snapshot／readonly-worker 的签名、权威修订、登录和授权租约 | 保留真实身份／归属验证；没有放宽签名、反重放或用伪造新鲜投影代替权威源。未配置路径实测 503；自动续签／续流接线仍为 G4 |
| LEA 的签名信封 expires_at 和反重放 | 属于真实命令授权边界，未改动或绕过；Linux 只测解析器，没有声称 Windows 执行通过，见 G2／G6 |
| agent-heal 的健康判断 | 只决定修复结果／诊断，不作为本次连接、输入或快照准入；没有触发生产自愈或服务操作 |
| 许可冻结核心的到期与账号授权 | 冻结字节不动；本次不通过绕开许可／身份制造可用假象。缺数据诚实失败，基本权限与 fast 权益分别实测 |

## 计时与诚实状态

evidence/measurements.json 是回环夹具上的两次样本，非生产性能承诺，采样时有其他测试并行：

| 样本 | 连接 | 首次观察到绘制 | 重连 | 输入回显 | 宿主执行回执 |
| --- | ---: | ---: | ---: | --- | --- |
| 冷开 | 706 ms | 718 ms | 6702 ms | 未度量 | 不可用 |
| 预热后打开 | 1601 ms | 1611 ms | 7166 ms | 未度量 | 不可用 |

连接从点击计时，包含解析／预检开销，不因重连改写。首帧只在当前通道实际 drawImage 成功后记录；画布大小或 MeshCentral 的 FirstDraw 屏幕尺寸标志不能单独伪造首帧。这里是浏览器首次观察到绘制，不含宿主采集时间证明；已预热但观测钩子安装前绘制的画面不反推时间。

重连从发现断开单独计时。没有把截图回退叫直连，没有把本地输入提交、回显或模拟器收到消息当宿主执行。上述重连数秒的样本也没有被描述成低延迟视频已达标。

## 剩余 6 个设计／集成缺口

这些缺口保持真实失败／未知。产品口径没有修改，不自行编造签发方、宿主回执、通道或发布包。

| 编号 | 缺什么、实测证据 | 建议接口／补齐方式 | 需负责／定夺 |
| --- | --- | --- | --- |
| G1 | 快速视频适配器及 Pro 选择入口未串起来。openSession 对有效 Pro 实测询问 0 次；只有权益资格，图片／RGBA 不能算视频。到期／续费的真实视频切换也无法完成 | 服务端返回有资格与实际可用通道两个不同字段；前端选 video／snapshot；适配器 open／switch／resume 返回真实连接句柄及 video、实际编码和失败码。缺组件报不可用，用户可明确选快照，不静默冒充视频 | QFCore／媒体负责人提供真实视频实现；前端负责人接入口；站长批准接线 |
| G2 | touch5-receipt.cjs、touch5-session.cjs 实际加载缺失；没有宿主操作去重账、可查询结果或回执端口。超时不能判断是否执行 | submit(operationId, account, deviceId, sessionId, action)；query(operationId) 返回 queued／sent／host-executed／failed／unknown；只有真实宿主签发并持久化执行结果，客户端提交不等于成功。断线不盲重放未确认动作 | 宿主／输入协议负责人，服务端持久化负责人；站长指定真实宿主权威 |
| G3 | 多查看会话资源已隔离，但没有生产控制权交接协议证明键鼠不丢不重。丢弃旧通道的待发动作只是局部安全行为 | 独立 sessionId 与 host control epoch／sequence；宿主处理释放按键、交接和已接受序号。用户 API 权限默认全开，不借健康或回执判断另设准入门 | 宿主输入负责人和客户端负责人共同确定协议；站长拍板协调体验 |
| G4 | 现有原生路径需要真实签名权威、授权修订与短租约。默认配置、签发／消费、续签／续流尚未形成可运行产品链；不能靠删验签或伪造 fresh 状态满足保持连接 | 由既有真实身份源提供 renew／resume，保持原 deviceId 和会话意图；客户端自动续签，权威临时不可用显示未知并重试。保留签名、归属、撤权和反重放，不拿健康探针授予或撤销权限 | 已有身份／权威服务负责人提供批准的配置和真实发布端口；站长批准绑定值 |
| G5 | 运行中更新仍是 remind，真实 Dart 合同断言 TODO 失败。Windows 也没有已接入的运行中自动安装＋同设备会话交接；网页旧脚本更新链未证明 | 校验正式签名清单和安装包后自动交接；持久化账号／页面所属的原设备意图，安装后恢复。安装／OS 权限失败要诚实可重试；未校验包不安装，不能改正式号或下载单假造升级 | 发布／Windows／Android／Web 负责人；站长提供批准发布物及第四端验收目标 |
| G6 | 默认扩展 qfcore session／view、native login／view 实测不可用；没有可运行的真实 worker、宿主和完整四端测试环境。损坏旧 API 绑定记录也需依据真实归属修复，不能自动猜 | 配齐经批准的 worker 路径与散列、native 配置、真实 account／device 绑定源、宿主输入端口和各端验收包；建立真实宿主重启、视频、剪贴板和 OS 升级验收环境。旧坏数据由拥有者提供可信备份／映射再迁移 | QFCore／运维／各端负责人交付；站长指定环境与可信数据源。本分支不部署、不伪造配置 |

## 基线失败、未运行与边界

基线原样执行 6 个既有服务端文件测试时，4 通过、2 失败。失败的是 test-presence.js、test-guardcheck.js：导入服务端时许可核心拒绝缺失的 state.json，错误为 LICENSE_STATE_UNAVAILABLE；还没进入测试断言。证据为 evidence/baseline-server.tap。这不是本次引入，也没有算成本次修复。

本次另观察到一次非稳定浏览器结果：与逐件回滚复测并行、2 个 worker／30 秒测试预算时，原有“返回设备列表”用例超时，36 项通过、1 项超时，保留于 evidence/web-browser-loaded-before.out。这不是上述基线导入失败。原用例用单 worker、原 30 秒预算单跑通过，见 evidence/web-browser-focus.out；随后完整 37 项用单 worker、60 秒预算复跑通过，见 evidence/web-browser-final.out。复跑保留原断言，延长测试预算不算产品修复；这次超时的触发根因尚未确证，不能仅凭复跑通过宣称已消除。该单跑和前次 36 项不重复加数。

test-presence.js 与 test-guardcheck.js 只在临时目录用许可核心既有 allowEmptyState 显式准备测试数据后实际通过，计在 11 个回归项中；没有修改冻结核心或生产默认加载策略。夹具曾在跨整秒读取时生成不同权威快照，产生一次偶发 403（保留于 evidence/fixture-clock-before.tap）。已把这个测试快照固定为一次发布值，生产鉴权字节没有因此改变，并重新验证受影响提交。夹具最初的启动错误、验证工具中断／超时不算产品问题，也不作为有效红灯或通过证据；最终原始日志和结构化结果才是交付依据。

Flutter／Electron／真实 Windows 宿主没有运行的部分不计通过。Android 配色测试执行真实纯 palette getter，Color 仅做数值适配；网页配色是 Chromium 实际计算样式。未把这些替代真实 Flutter 界面或 APK 编译。

冻结核心 SHA256：fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077，与基线相同。正式 package、pubspec、build-info、version、release／下载清单没有变更；详见 evidence/boundaries.json。新增的身份／目标检查只防止串设备和迟到回调，不是健康、新鲜度或回执门；默认 API 六项全开仍通过实测。F26 仅遵守既有 stopInput 只看／控制权限，与鼠标触控一致，不引入新判定门。

会话区域按渲染时的服务端权益投影使用普通黑白灰、有效 Pro 黑金，过期投影渲染为灰度；连接中的真实视频迁移仍属 G1。Android 既有 blue 偏好键保留兼容，不以改存储键制造用户设置迁移。远端桌面像素保持原色。没有新增配对码、许可旁路、假执行回执或正式更新包。

## 复跑

~~~bash
export TMPDIR=/path/to/owned-temp
export GROWTH_DART=/path/to/dart
export NODE_PATH=/path/to/test-node_modules:/path/to/chat-node_modules
node --test --test-concurrency=2 --test-timeout=60000 \
  server/ext/test-connect-*.cjs server/webapp/tests/unit/*.test.mjs
node --test ops/codex-connect-audit-20261230/audit-contracts.cjs
node --test ops/codex-connect-audit-20261230/audit-http.cjs
node --test ops/codex-connect-audit-20261230/audit-regressions.cjs
QF_BROWSER_EXECUTABLE=/path/to/chromium npx playwright test \
  -c server/webapp/tests/playwright.config.mjs --workers=1 --timeout=60000
QF_BROWSER_EXECUTABLE=/path/to/chromium npx playwright test \
  -c ops/codex-connect-audit-20261230/fixtures/playwright.config.mjs
~~~

GROWTH_DART 是这些独立 Dart 包装测试沿用的可执行文件环境变量名，不导入 growth 分支实现。依赖应按仓库现有测试锁文件安装；WS／libsodium 依赖按原好友测试的既有要求准备。所有 fixture 只监听 127.0.0.1 动态端口，不访问正式账号或主机。
