# B1 网页第二阶段实施报告

登记号：QFR-300-B1-WEB-STAGE2-IMPL-20261212-001

本轮结论 **PARTIAL**。工作起点为既有分支 ci/web-stage2-impl @ b9ee19ffd8c2b36e1e254bf08c7bed2c9fc72943；以下首次实施记录保留供对照。首次实施：从固定`d0a08ed3a70fccd26eb278b50bace4c266a77e1f`新建`ci/web-stage2-impl`。新增独立只读控制台`server/webapp/stage2.html`及client/UI模块，不改既有原生端、后端权限、旧SPA远控实现。此前9项专项通过不等于真实后端验收。本轮12项通过，详情按下列增补证据。

## §一 范围对照表

按SCOPE先身份和只读；16进5留不改。新入口独立，便于父线隔离接入真实同源后端后逐项取证；旧控制台保留。未收到43同版原型路径或44/45具名屏清册，不能用21填43，也不能声称剩22项。

|源码视图键|业务|本次接线/处置|状态|
|---|---|---|---|
|login|登录|/qf-login→/license/api/me|PARTIAL（接线/说明；真实后端与浏览器未验）|
|gate|资格引导|/license/api/me|PARTIAL（接线/说明；真实后端与浏览器未验）|
|register|注册|仅说明、未接提交|PARTIAL（接线/说明；真实后端与浏览器未验）|
|home|首页|/home/api/stats|PARTIAL（接线/说明；真实后端与浏览器未验）|
|session|设备会话|范围外、未实施|NOT_RUN（范围外保留）|
|devices|设备列表|/home/api/stats.devices|PARTIAL（接线/说明；真实后端与浏览器未验）|
|device|设备详情|同源设备列表唯一对象匹配|PARTIAL（接线/说明；真实后端与浏览器未验）|
|files|设备文件|范围外、未实施|NOT_RUN（范围外保留）|
|remote|旧远控|范围外、未实施|NOT_RUN（范围外保留）|
|friends|好友|/api/friends/me|PARTIAL（接线/说明；真实后端与浏览器未验）|
|chat|聊天|/chat/api/friends，仅联系人|PARTIAL（接线/说明；真实后端与浏览器未验）|
|forum|论坛|/api/forum/boards，仅板块|PARTIAL（接线/说明；真实后端与浏览器未验）|
|post|帖子详情|/api/forum/posts/p<编号>|PARTIAL（接线/说明；真实后端与浏览器未验）|
|support|客服|仅说明、不建会话|PARTIAL（接线/说明；真实后端与浏览器未验）|
|purchase|购买|仅/ license/api/me权益查询，无交易|PARTIAL（接线/说明；真实后端与浏览器未验）|
|orders|订单|/license/api/pay/orders GET|PARTIAL（接线/说明；真实后端与浏览器未验）|
|points|积分|/points/api/me GET|PARTIAL（接线/说明；真实后端与浏览器未验）|
|apikeys|API密钥|范围包留后续，未接|NOT_RUN（范围外保留）|
|profile|个人资料|/profile/api/me GET|PARTIAL（接线/说明；真实后端与浏览器未验）|
|appeal|申诉|仅说明、未提交/裁定|PARTIAL（接线/说明；真实后端与浏览器未验）|
|admin|站长管理|范围外、未实施|NOT_RUN（范围外保留）|

43行仍是来源范围包的收件槽，不是原始路由ID；全部未验证。逐行保留，不强配、不猜路径。

|收件槽|原型身份|状态|
|---|---|---|
|W01|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W02|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W03|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W04|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W05|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W06|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W07|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W08|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W09|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W10|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W11|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W12|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W13|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W14|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W15|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W16|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W17|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W18|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W19|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W20|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W21|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W22|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W23|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W24|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W25|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W26|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W27|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W28|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W29|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W30|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W31|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W32|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W33|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W34|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W35|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W36|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W37|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W38|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W39|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W40|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W41|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W42|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|
|W43|未收原路径/原ID|NOT_RUN：不能与21源码视图强配|

|Windows槽|状态|Android槽|状态|
|---|---|---|---|
|Win01|NOT_RUN：原型清册未收，未改原生|Android01|NOT_RUN：原型清册未收，未改原生|
|Win02|NOT_RUN：原型清册未收，未改原生|Android02|NOT_RUN：原型清册未收，未改原生|
|Win03|NOT_RUN：原型清册未收，未改原生|Android03|NOT_RUN：原型清册未收，未改原生|
|Win04|NOT_RUN：原型清册未收，未改原生|Android04|NOT_RUN：原型清册未收，未改原生|
|Win05|NOT_RUN：原型清册未收，未改原生|Android05|NOT_RUN：原型清册未收，未改原生|
|Win06|NOT_RUN：原型清册未收，未改原生|Android06|NOT_RUN：原型清册未收，未改原生|
|Win07|NOT_RUN：原型清册未收，未改原生|Android07|NOT_RUN：原型清册未收，未改原生|
|Win08|NOT_RUN：原型清册未收，未改原生|Android08|NOT_RUN：原型清册未收，未改原生|
|Win09|NOT_RUN：原型清册未收，未改原生|Android09|NOT_RUN：原型清册未收，未改原生|
|Win10|NOT_RUN：原型清册未收，未改原生|Android10|NOT_RUN：原型清册未收，未改原生|
|Win11|NOT_RUN：原型清册未收，未改原生|Android11|NOT_RUN：原型清册未收，未改原生|
|Win12|NOT_RUN：原型清册未收，未改原生|Android12|NOT_RUN：原型清册未收，未改原生|
|Win13|NOT_RUN：原型清册未收，未改原生|Android13|NOT_RUN：原型清册未收，未改原生|
|Win14|NOT_RUN：原型清册未收，未改原生|Android14|NOT_RUN：原型清册未收，未改原生|
|Win15|NOT_RUN：原型清册未收，未改原生|Android15|NOT_RUN：原型清册未收，未改原生|
|Win16|NOT_RUN：原型清册未收，未改原生|Android16|NOT_RUN：原型清册未收，未改原生|
|Win17|NOT_RUN：原型清册未收，未改原生|Android17|NOT_RUN：原型清册未收，未改原生|
|Win18|NOT_RUN：原型清册未收，未改原生|Android18|NOT_RUN：原型清册未收，未改原生|
|Win19|NOT_RUN：原型清册未收，未改原生|Android19|NOT_RUN：原型清册未收，未改原生|
|Win20|NOT_RUN：原型清册未收，未改原生|Android20|NOT_RUN：原型清册未收，未改原生|
|Win21|NOT_RUN：原型清册未收，未改原生|Android21|NOT_RUN：原型清册未收，未改原生|
|Win22|NOT_RUN：原型清册未收，未改原生|Android22|NOT_RUN：原型清册未收，未改原生|
|Win23|NOT_RUN：原型清册未收，未改原生|Android23|NOT_RUN：原型清册未收，未改原生|
|Win24|NOT_RUN：原型清册未收，未改原生|Android24|NOT_RUN：原型清册未收，未改原生|
|Win25|NOT_RUN：原型清册未收，未改原生|Android25|NOT_RUN：原型清册未收，未改原生|
|Win26|NOT_RUN：原型清册未收，未改原生|Android26|NOT_RUN：原型清册未收，未改原生|
|Win27|NOT_RUN：原型清册未收，未改原生|Android27|NOT_RUN：原型清册未收，未改原生|
|Win28|NOT_RUN：原型清册未收，未改原生|Android28|NOT_RUN：原型清册未收，未改原生|
|Win29|NOT_RUN：原型清册未收，未改原生|Android29|NOT_RUN：原型清册未收，未改原生|
|Win30|NOT_RUN：原型清册未收，未改原生|Android30|NOT_RUN：原型清册未收，未改原生|
|Win31|NOT_RUN：原型清册未收，未改原生|Android31|NOT_RUN：原型清册未收，未改原生|
|Win32|NOT_RUN：原型清册未收，未改原生|Android32|NOT_RUN：原型清册未收，未改原生|
|Win33|NOT_RUN：原型清册未收，未改原生|Android33|NOT_RUN：原型清册未收，未改原生|
|Win34|NOT_RUN：原型清册未收，未改原生|Android34|NOT_RUN：原型清册未收，未改原生|
|Win35|NOT_RUN：原型清册未收，未改原生|Android35|NOT_RUN：原型清册未收，未改原生|
|Win36|NOT_RUN：原型清册未收，未改原生|Android36|NOT_RUN：原型清册未收，未改原生|
|Win37|NOT_RUN：原型清册未收，未改原生|Android37|NOT_RUN：原型清册未收，未改原生|
|Win38|NOT_RUN：原型清册未收，未改原生|Android38|NOT_RUN：原型清册未收，未改原生|
|Win39|NOT_RUN：原型清册未收，未改原生|Android39|NOT_RUN：原型清册未收，未改原生|
|Win40|NOT_RUN：原型清册未收，未改原生|Android40|NOT_RUN：原型清册未收，未改原生|
|Win41|NOT_RUN：原型清册未收，未改原生|Android41|NOT_RUN：原型清册未收，未改原生|
|Win42|NOT_RUN：原型清册未收，未改原生|Android42|NOT_RUN：原型清册未收，未改原生|
|Win43|NOT_RUN：原型清册未收，未改原生|Android43|NOT_RUN：原型清册未收，未改原生|
|Win44|NOT_RUN：原型清册未收，未改原生|Android44|NOT_RUN：原型清册未收，未改原生|
|—|—|Android45|NOT_RUN：原型清册未收，未改原生|

## §二 登录接线验收

续做：合成 HTTP 登录夹具通过；未把它计作真实登录。隔离运行时实查未安装 MeshCentral 核心和 ws，树中只有 public/views；loginshim 固定依赖 /opt 数据与回环 8443。未向生产认证，也未伪造身份或会话。真实成功登录 NOT_RUN。


新入口仅同源POST`/qf-login`，用既有账号密码字段，不绕过原登录垫片；成功后必须GET`/license/api/me`回`ok:true`且账号与输入一致。冻结/封禁/锁定响应、forceLogout和activeBan不能进入普通数据展示。旧cookie属于另一账号时不能冒充本次登录成功。密码只在本次提交内存使用，提交结束清空密码框，不保存cookie内容或密钥。会话/路由变化用代数和AbortController取消/丢弃旧响应，不回填旧账号。

|验收|结果|证据|
|---|---|---|
|同源登录→权威会话二次验证|PASS_SCOPED|client.test测试；只证明传输与合同执行|
|旧账号cookie不能冒充新登录|PASS_SCOPED|新增明确反例|
|401/403、受限状态与响应格式错误|PASS_SCOPED|没有落为空成功/普通壳|
|切号及迟到响应隔离|PASS_SCOPED|IDENTITY_CHANGED/STALE反例|
|真实MeshCentral登录成功|NOT_RUN|仓库缺meshcentral core与pass模块，未提供可用隔离账号/真实认证服务；没有连生产|

## §三 只读业务接线验收

续做：新测使用仓库原版 server/forum/server.js、临时合成数据库与回环随机端口，Stage2Client.request 对 /api/forum/boards 的真实 HTTP 回执为四个板块；help 已发布及待审样本各一，计数为 1。不存在帖子 p9999 实返 404。仅这两个公共接口子项 PASS；不含登录、客户端 read() 的身份预检或浏览器验收。新增帖子及回复展开、板块说明与积分使用天数展示。两条字段投影测试通过，不当作真浏览器。完整原始回执见 evidence/followup/tests.json。


固定路径白名单只允许列明GET与唯一登录POST；真实远控、设备文件、密钥生成/吊销、支付、积分兑换、资料修改及管理写入全部无新接线。每次读取先核当前同源会话，不使用缓存样例当资产；设备空集与格式/服务失败分开。未知路由明确报不存在，不默认回首页；请求失败清除当前内容，保留可读错误并可刷新。

UI采用DOM textContent与字段白名单，不渲染任意后端HTML，不展示password/token/完整key等字段。对尚未完成的字段映射明确显示“数据已返回；此字段尚未完成展示映射”，不伪造业务值。客服/申诉/注册部分只给未接线说明，不执行越界动作。

|范围|本次状态|限制|
|---|---|---|
|设备列表/单设备|PARTIAL|代码接真实同源契约，HTTP合成夹具通过；真实设备服务未连|
|本人资格、权益、资料、积分、订单|PARTIAL|固定GET接线已做；实际后端字段全映射及逐业务成功记录未齐|
|好友/聊天联系人/论坛板块/帖子|PARTIAL|只读请求已做，聊天消息、完整论坛列表/分页等仍待完善，未宣称完整业务完成|
|客服/申诉/注册|PARTIAL|安全说明与明确未接线；完整只读业务入口/受限工单需续接|
|API密钥|NOT_RUN|范围原文列为“留”，本分支不继承W7实施|

本次最终专项9/9，exit0，命令/原输出在evidence/final-client-tests。HTTP测试确实通过本地TCP传输，但后端明确标为`ISOLATED_HTTP_CONTRACT_FIXTURE`，合成fixture-alice/device，**不是实际QFRemote后端、不是生产数据**。实际后台接通K2未满足。没有把独立X1/B1范围包历史自报当本次复跑。

## §四 范围外三类登记

|能力|处置|证据|
|---|---|---|
|真实远控|范围外、未实施|无session/remote路由，无WS/控制派发；白名单拒绝|
|设备文件|范围外、未实施|无files路由/文件读写上传下载；白名单拒绝|
|特权写入|范围外、未实施|无后台/发钥/购买/兑换/审核POST；仅登录POST|

前端白名单是本入口的范围控制，不代替后端权限，也不能阻止用户自行打开原系统其他入口；后端原有权限仍为权威。

## §五 自行决定登记

续做决定 F1：保留身份预检而非为验证论坛移除登录；F2：只读公共接口的回执与已登录端到端回执分别计分；F3：独立真实端口失败不改业务服务以模拟通过。


D01：按已给范围建立独立stage2入口，避免沿用原SPA视图时顺带启动预热远控、写接口或混淆未接线状态；不修改生产路由或nginx。
D02：使用现有同源接口，不创造无实际后端的成功API、不将Mock配置成生产后备。
D03：把HTTP夹具、源码接线、真实后端与浏览器实测四类分开记，9个测试不是9条真实业务通过。
D04：缺原型目录时保留43/44/45逐行NOT_RUN；已收21处理器只作源码键，不改分母。
D05：无合法隔离认证后端时不使用生产账号/数据；完整真实后台验证留明确阻断，不把静态HTTP200当登录跑通。

## §六 未完成／未验证清单

K1 PARTIAL：登录与部分只读模块已实施测试，业务字段/分页/全部16项尚未完整；K2 PARTIAL：仅公共论坛子服务有真实响应，整套登录＋用户态只读验收未通过；K3 PASS（如实登记）：43槽均NOT_RUN，21与43未强配；K4 PASS（范围控制）：三类未新接，真实浏览器未验有登记。整体PARTIAL。

待完成：真实隔离MC/loginshim/ext/friends/chat/forum同源环境、测试账号与合法读数据；全部16项字段和页面完整呈现；客服/注册/申诉读合同；43路由正本和Win44/Android45清册；真实浏览器冷启动/刷新/主题/移动/错误回执矩阵。运行入口为同源`/stage2.html`，需父线开发环境静态服务该目录并配现有后端；本轮未部署或发布。

3.0.0 NO-GO、REL0/5保持；未合入、未签名、未触生产或真钱。最终SHA/提交与逐文件MANIFEST由交付身份记录列出。

续做最终：12/12 含原9项、字段投影2项、真实本地论坛1项；不代表12项完整业务验收。论坛真实服务后台账号同步按预期 auth-failed，无服务账号登录。清单逐文件列入新代码及回执，不自哈希。3.0.0 NO-GO，REL 0/5。
