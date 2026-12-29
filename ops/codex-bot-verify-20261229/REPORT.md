# Grok Bot 后端新增件验真与可挑提交

交付人：Codex；委托人：Muse。实测时间：2026-12-29，Node v24.22.3，Linux 隔离工作树。

**交付分支：`candidate/codex-bot-verify-20261229`。7 个功能提交 + 1 个报告/证据提交。7 件均已分别从干净 main 单独 cherry-pick 并通过各自测试；在完整候选树逐件 revert 均无冲突。** 完整候选专项 **70/70**，真实 ext HTTP 路由另有 **16/16** 检查通过，首页实际渲染检查通过。历史 44 件保护在 Bot 与 aa 基线分别 **44/44**。本报告不增加正式验收分：**仍 0/8，未发版，线上口径仍 2.4.4**。

没有合入 main、没有部署、没有修改 `license-core.js` 冻结字节、正式版本文件、软件依赖清单或下载清单。测试账号、许可账本、TLS 证书、会话、设备令牌均为本地合成材料，未读取或操作生产账号。

## 1. 实际提交链和比较基线

远端 `bot/qfr-backend-remainder-20261229` 的头精确为指定提交。实际链与任务一致：

```text
7ad9046b6f5da90c055ce26a365986fce8aaf809
  parent ede82c3ce2d7e0c68e380765ba089358bb5a7974
ede82c3ce2d7e0c68e380765ba089358bb5a7974
  parent aa5b9ba13b5fa90a4dcb7ba824caaf81a34b7545
aa5b9ba13b5fa90a4dcb7ba824caaf81a34b7545
  parent f7f0b23f6f912660b44d24158e2c2ed9f0887fe7
f7f0b23f6f912660b44d24158e2c2ed9f0887fe7
  parent 43ba4f1bdcbd9ea6c9e69deea4dba9088e2c3a3d
```

原始元数据：[commit-chain.txt](evidence/commit-chain.txt)。验真范围严格为 `aa5b9ba1..7ad9046b`，共 **2 个提交、14 个文件，791 行增加、65 行删除**。未使用 Bot 自报的错误分支或错误头提交。

候选基线是开始工作时的当前 `origin/main`：`886c7bd89224dfbdf2e7e8775350e16af2ccb439`，交付前再次查询远端仍为此值。原 Bot、aa 基线、main 基线分别保存在独立工作树，测试前均核对 HEAD。候选功能代码头为 `d9668f8a519d358e5b6d8db214e40094f3c28f0b`；最后一个提交仅加入本报告、审计脚本和实测证据。报告提交由分支头解析，最终交付消息提供其实际 SHA，避免在提交内容中伪造自身 SHA。

## 2. 逐件裁决与候选提交

“原件”指指定 Bot 头；“修后可挑”指本分支给出的完整独立提交。下面的七件是本次工程拆分，不是正式验收的八件。

| 件 | Bot 原件裁决 | 实测证据与裁决理由 | 候选结果 / 独立提交 |
|---|---|---|---|
| 社交注销清理：好友、论坛、聊天 | **有问题需修** | 混合大小写清理、聊天/好友门文件落盘失败返回、重复保存会话有改进。原新增 HTTP 2/2 通过。但额外坏库恢复测试在 Bot **2/3**：磁盘修好后仍用启动时的空 `postsDb` 覆盖，`p1` 消失，报 `Cannot read properties of undefined (reading 'author')`。aa 的同组探针 **0/3**，坏库问题亦存在，标注**基线同失败**。 | **修后合格可挑**。注销前独立读取并验证四个论坛存储；坏库回 503，不覆盖；修复后用真实磁盘数据清理。好友与聊天持久化失败不报成功。双钥门保留；未新增发送器、未开启扫掠。专项 **6/6**。`aa90c6ad87f8f6d91c03c5068adc30ebc93f6a03` |
| 注销会话撤销确认 | **合格可挑** | 真实 `buildInvalidationReceipt` 的确认字段是 `allRevoked`，不能忽略返回后直接 `{ok:true}`。覆盖可确认/不可确认的 webPush、空回包、失败回包；未确认时所有后续清理均不执行，申请仍 pending。 | **合格可挑**，专项 **2/2**。适配 main 时顺带移除其旧 `delete-account -> ban`，使用 `BAN_REFUSED`、`available:false`；核心预检识别未 armed 的适配器，执行开关仍默认关闭。`4f707ff34d0c6cd3ad47056a5ba01c6048886439` |
| 反馈同号闭环与 HTTP 查询 | **有问题需修** | 票号校验、重载去重和 GET 同号查询有效；独立 IO 探针却复现：首次 `EISDIR`，重试 `ok:true, duplicate:true`，重载后记录为 null。原因是写盘前先修改内存。aa 探针结果相同，标注**基线同失败**，不是本批新引入。 | **修后合格可挑**。先原子写成功再替换内存；提交、失败转成功、清理均不在 IO 失败后留下假状态；HTTP 返回 503 `FEEDBACK_IO`。专项 **5/5**，覆盖真实本地 HTTP、重启、串号、失败重试。`9e002687f832870259975603bde66668c666a15a` |
| K2 网关 + 合同测试时钟 | **合格可挑** | 网关将硬件字段交给真实 wiring 拒绝，避免被静默丢弃；400/401/403/404/409/503 映射实测。Bot 合同 **37/37**、原网关 **4/4**、准备层 **16/16**。aa 旧合同冻结在 12-12，账本保存时把 d7 钥判过期：有界重跑 **13 通过 / 23 失败 / 1 取消**。改成当前时间解决该基线测试问题，未修改许可核心。 | **合格可挑**。main 缺 gateway/wiring，随本件带入最小运行模块和原合同测试；复用 main 现有支持引擎，不搬整条 Bot 历史。合同 37 + 原网关 4 + 本次新增 3 = **44/44**。`27793b35d242045cd33f57fb55f08aeb16e6ebf3` |
| 产品会话 API 密钥 / 设置额度 | **原写法不合格不挑** | 独立实际生成探针证实 `issued.manual.includes(issued.secret) === true`，aa 同样如此，标注**基线同失败**。即使历史保护测试要求手册带密钥，也不能覆盖 Muse 本次底线。Bot 对 HTTP 自报 `quotaTotal` 的过滤及 STORED/NO_TABLE 区分方向正确，但不能连同泄露手册原样挑。 | **重做后合格可挑**。保留 main 清洁手册与设备令牌归属证明；手册始终不接收秘密，秘密只在生成/换钥响应的 `secret` 字段交付一次，响应 no-store。补状态、用户开关、换钥与落盘；无表不编造额度，已存上限如实 STORED。专项 **7/7**。`73b12d7f32bacd7c73e1a7869cbc6329b693eeac` |
| 首页移动设备名额文案 | **合格可挑** | 实际调用 `homePageHtml()`：三处均为 Android 3.0 / Apple 3.0.1；2+2 合同名额与 Pro 并发说明保留；四个既有品牌蓝色值未出现。只修改文案，不碰版本或下载。 | **合格可挑**，渲染检查通过；本件无额外测试文件。`f255e6ece8c41707d0bf2821037ebc118d374ba7` |
| 521 候选账本校验器 | **有问题需修** | 实际传入 `rollup.total=999`、其他三项保持 31/54/217，Bot 错误返回 `ok:true` 并静默改写成 521。新文件，aa 无此模块，不记作基线失败。 | **修后合格可挑**。四个汇总数均校验；显式 accepted/closed/writeOff 与非零 closedCount 拒绝；缺源不造行，输出仅 candidate。专项 **6/6**。`d9668f8a519d358e5b6d8db214e40094f3c28f0b` |

证据：社交 [Bot 探针](evidence/bot-social-probe.tap)、[aa 探针](evidence/aa-base-social-probe.tap)、[候选](evidence/candidate-social.tap)；会话 [候选](evidence/candidate-revoke.tap)；反馈/API/账本 [Bot 独立探针](evidence/bot-independent-probes.jsonl)、[aa 同探针](evidence/aa-base-independent-probes.jsonl)、[反馈](evidence/candidate-feedback.tap)、[API](evidence/candidate-api-key.tap)、[账本](evidence/candidate-ledger.tap)；[K2](evidence/candidate-k2.tap)、[首页](evidence/candidate-home.json)。

### 原 14 个路径的覆盖映射

| Bot 路径 | 已审核内容 / 去向 |
|---|---|
| `server/ext/account-feedback.cjs` | 反馈件，修复内存先行导致的假成功 |
| `server/ext/account-social-purge.cjs` | 社交件，大小写、关系、会话、错误码 |
| `server/ext/home-page.js` | 首页件，精确三处文案 |
| `server/ext/k2-gateway.js` | K2 件，硬件字段与错误映射 |
| `server/ext/product-session/api-key-desk.cjs` | API 件，重做 main 适配并移除手册秘密风险 |
| `server/ext/server.js` | 按会话撤销、反馈、API 三件分别提交；未整文件覆盖 |
| `server/ext/session-revoke-eval.cjs` | 会话撤销件，真实 receipt 行为测试 |
| `server/ext/test-backend-remainder-20261229.cjs` | 原 7 项全部实跑；作为审计材料。未整份移入 main：跨件依赖、缺少手册底线测试、主要路由断言只查源码，不能独自证明行为 |
| `server/ext/test-social-purge-http-20261229.cjs` | 原 2 项实跑并移入社交件，新增第 3 项坏库恢复测试；重试次数不作为成功标准，以磁盘结果为准 |
| `server/forum/server.js` | 社交件，独立读取四库、失败状态、会话与 SSO 清理 |
| `server/friends/chat/chat-server.js` | 社交件，无条件保存确保失败后重试落盘 |
| `server/friends/server.js` | 社交件，共享撤销、门文件、聊天与锁桥失败不假报成功 |
| `server/k2-wiring/test-contract.js` | K2 件，替换失效的固定时间 fixture |
| `tools/ledger-521-validator.cjs` | 账本件，补 total 与显式销账标记校验 |

## 3. main 差异、冲突与适配裁决

对原始 `aa..Bot` patch 在干净 main 上执行 `git apply --check`，实际失败，原文保存在 [raw-patch-vs-main.txt](evidence/raw-patch-vs-main.txt)。这是版本/依赖差异，不是忽略的冲突：

1. main 无 `account-feedback.cjs`、`account-social-purge.cjs`、`account-delete-gate.cjs`、`k2-gateway.js` 和 `k2-wiring/`。社交件带自己的双钥与清理模块；反馈件带自己的存储与 HTTP 模块；K2 件带自己的 gateway/wiring 与合同测试。每件只复用 main 已有实现，不依赖另一个候选提交。
2. main 的好友、论坛没有新的注销接收路由；使用其现有状态、持久化、共享撤销、聊天和锁桥对象接入，不替换整个服务文件。接收端双钥缺一不执行；发送侧没有新增自动触发器。
3. main 的 `accountDeletionSteps()` 仍有 ban-as-delete，且预检未识别 `available:false`。会话件局部替换这两处，恢复本任务底线；不带入 Bot 历史的其他注销、Pro、档案、设备逻辑。
4. main 的 API 密钥台原本四个方法为 `generate/downloadManual/revoke/verify`，没有 Bot 依赖的设置、列表、换钥和 `direct-use/entry-contract`。本件保留四个接口，增加可独立使用的设置/状态/换钥；**不搬入** Bot 的 `generateOwned`、`stopKey`、`aiUse`、手册带 secret、额度/过期停控路径。用户开关默认全开并由本人保存；自报 `quotaTotal` 不作服务授权额度，也没有新增健康、新鲜度、过期或回执门去拦键鼠、快照、连接。已有磁盘额度才显示 STORED；无额度为 NO_TABLE。
5. 首页只套用三处文案；没有携带 Bot 其他前端、3.0 版号、下载门或主题修改。
6. 账本是独立校验模块，不接生产存储、不导入实际账、不改变 31/54/217，不把测试 fixture 记成真实编号。

因此候选相对 main 的功能代码是 25 个路径，而非机械复制原 14 文件；新增路径是按件闭合的运行依赖、HTTP 适配与行为测试。[source-manifest.json](evidence/source-manifest.json) 记录功能代码头、每文件 SHA256 与冻结核对。

### 独立挑件和回滚的实际验证

[独立挑件日志](evidence/independent-picks.json)：每次回到 `886c7bd8`，只挑**一个**上述提交，然后运行该提交自己的测试。7/7 挑件成功，无人工解决冲突；反馈和 API 的 `server.js` 由 Git 自动合并，各自测试仍通过。测试数依次为 6、2、5、44、7、首页渲染检查、6。

[独立回滚日志](evidence/independent-reverts.json)：每次从完整功能树 `d9668f8` 出发，只 revert 一个功能提交，7/7 成功，无冲突。这项验证的是回滚可应用性，没有把回滚后的整套功能重新验收冒写成通过。

父线可按表逐个 `git cherry-pick <完整 SHA>`，不需要先挑报告，也不需要挑齐其他六件。以上结论针对明确的 main 基线；未知的其他合入树若已有同名模块，须依据本节差异做合并，不能把当前 main 的无冲突结果扩大到任意分支。

## 4. 实跑测试记录

所有计数均按真实运行器输出；不同表行会重复覆盖同一测试，不相加冒充更多独立用例。`K2 44` 与 `历史保护 44` 是不同集合。

| 对象 / 套件 | 通过 | 失败 | 取消 / 未跑 | 说明 / 原始输出 |
|---|---:|---:|---:|---|
| Bot 新增 7 + HTTP 2，首次 | 8 | 1 | 0 | 缺 `ws`，服务退出：[原文](evidence/bot-new.tap) |
| Bot 新增，装 ws 后 | 8 | 1 | 0 | 缺聊天静态 libsodium 分发文件：[原文](evidence/bot-new-with-ws.tap) |
| Bot 新增，依赖齐备后 | **9** | **0** | 0 | [bot-new-ready.tap](evidence/bot-new-ready.tap)；前两次失败没有擦除或算通过 |
| Bot 历史保护六文件 | **44** | 0 | 0 | [bot-protection44.tap](evidence/bot-protection44.tap) |
| aa 同一历史保护集合 | **44** | 0 | 0 | [aa-base-protection44.tap](evidence/aa-base-protection44.tap) |
| Bot K2 合同 | **37** | 0 | 0 | [原文](evidence/bot-k2-contract.tap) |
| Bot K2 原网关 | **4** | 0 | 0 | [原文](evidence/bot-k2-gateway.tap) |
| Bot K2 准备层三文件 | **16** | 0 | 0 | [原文](evidence/bot-k2-prep.tap) |
| aa K2 合同，首次 | 仅中途输出 | 已有断言失败 | **150 秒超时** | 没有完整汇总，绝不按完成计算：[原文](evidence/aa-base-k2-contract.tap) |
| aa K2 合同，5 秒 test timeout 有界复跑 | **13** | **23** | **1 取消** | 全部 37 项有汇总：[原文](evidence/aa-base-k2-contract-bounded.tap)；取消不是通过 |
| aa K2 网关 / 准备层 | **4 / 16** | 0 / 0 | 0 | [网关](evidence/aa-base-k2-gateway.tap)、[准备层](evidence/aa-base-k2-prep.tap) |
| 候选完整专项 | **70** | **0** | **0** | [candidate-all.tap](evidence/candidate-all.tap)，包括社交 6、撤销 2、反馈 5、K2 44、API 7、账本 6 |
| 候选真实 ext dispatch HTTP 冒烟 | **16 检查** | **0** | 0 | 真正 `createExtServer()`、合成本站会话、回环监听，检查鉴权/反馈同号/串号/API 状态/设置/换钥/下载秘密隔离：[原文](evidence/candidate-ext-http.txt)；不混入 70 的计数 |
| 候选首页实际渲染 | 通过 | 0 | 0 | [candidate-home.json](evidence/candidate-home.json) |
| main 原有六回归脚本，默认环境 | **4** | **2** | 0 | [原文](evidence/main-regressions.tap) |
| 候选同六脚本，默认环境 | **4** | **2** | 0 | [原文](evidence/candidate-regressions.tap)；两项均**基线同失败** |
| 显式本地许可 fixture 后，main guard / presence | **23 / 23 断言** | **0 / 0** | 0 | [guard](evidence/main-guardcheck-seeded.tap)、[presence](evidence/main-presence-seeded.tap)，各为一个脚本 |
| 同 fixture，候选 guard / presence | **23 / 23 断言** | **0 / 0** | 0 | [guard](evidence/candidate-guardcheck-seeded.tap)、[presence](evidence/candidate-presence-seeded.tap)；不把脚本内断言与运行器 test 数混加 |

重要失败原文要点：

- 新增 HTTP 首跑：`Error: Cannot find module 'ws'`；装 ws 后：`libsodium-wrappers dist not found — run npm install`。依赖齐备重跑 9/9。最终使用 ws 8.22.0、libsodium-wrappers 与 sumo 0.8.4，均装在隔离依赖目录；没有提交依赖目录或修改项目依赖清单。
- aa K2 旧 fixture：已付费授权出现 `false !== true`，AI 会话后续出现 `Cannot read properties of undefined (reading 'payload')`；会话并发测试因没有成功打开会话而等不到预期事件。有界复跑记录 23 失败、1 取消。Bot 改 fixture 时钟后 37/37；这是修正**基线测试失败**，不归咎于新网关，也没有绕过权益断言。
- 原六回归中的 `test-guardcheck.js`、`test-presence.js`：`LICENSE_STATE_UNAVAILABLE`，`License ledger unavailable (missing); no state was initialized or written.` main 与候选原文一致。随后使用核心公开的 `allowEmptyState:true` **只建立本地 fixture**，不改测试源码、不改冻结模块；两者各 23/23。其余四脚本（积分、权限设置、好友逻辑、锁桥）初跑即成功。
- 社交探针：aa 的好友/论坛保存失败错误返回 200；Bot 改进后这两项通过。额外论坛坏库恢复仍丢失原帖子，故继续修，不能用原新增测试全绿掩盖。
- 反馈、手册秘密风险在 aa 与 Bot 真实探针同样复现，明确标为**基线同失败**；但仍按本任务底线修复。521 total 漏验为新模块问题。

**历史 44/44 的边界**：main 本来没有该六文件及其完整历史依赖，本次没有为凑通过数搬入整套旧产品代码。44/44 是在指定 Bot 与 aa 原始树上真实重跑的结果，**不是声称候选 main 跑过原版历史 44**。该历史集合中还有明确要求“说明书带 secret”的旧断言，已与 Muse 当前底线冲突；候选以“生成、换钥、下载均无秘密”的新行为测试和真实 HTTP 检查为准，原集合未篡改。

### 复现命令与环境

环境与版本记录：[environment.json](evidence/environment.json)。工作树中的 `.gitignore` 排除了依赖，另外仅在本地 Git exclude 中排除聊天依赖符号链接。全部临时数据在 Cloud `/workspace/verify-tmp`。

候选专项命令（仓库根目录）：

```sh
node --test --test-reporter=tap \
  server/ext/test-codex-social-20261229.cjs \
  server/ext/test-social-purge-http-20261229.cjs \
  server/ext/test-codex-revoke-20261229.cjs \
  server/ext/test-codex-feedback-20261229.cjs \
  server/ext/test-codex-k2-20261229.cjs \
  server/ext/test-k2-gateway.js \
  server/k2-wiring/test-contract.js \
  server/ext/test-codex-api-key-20261229.cjs \
  tools/test-ledger-521-validator.cjs
node ops/codex-bot-verify-20261229/smoke-ext-http.cjs
```

本次实际运行还设置 `TMPDIR=/workspace/verify-tmp`、`NODE_PATH=/workspace/verify-deps/node_modules`，并将 `server/friends/chat/node_modules` 指向该隔离依赖目录，让聊天服务能读取其静态 libsodium 文件。测试证书由 OpenSSL 在临时目录生成。

Bot 新增命令：`node --test --test-reporter=tap server/ext/test-backend-remainder-20261229.cjs server/ext/test-social-purge-http-20261229.cjs`。

历史 44 文件：`server/ext/product-session/` 下的 `closeout-20261228.test.cjs`、`remainder-20261228.test.cjs`、`direct-use-20261228.test.cjs`、`gate-20261228.test.cjs`、`pack-20261228.test.cjs`、`closeout-20261229.test.cjs`，使用相同 Node TAP 参数。在 Bot、aa 原树各运行一次。

K2 原集合：`server/k2-wiring/test-contract.js`，`server/ext/test-k2-gateway.js`，`qa/k2-prep/{alignment,k2,snapshot-tdz}.test.mjs`；aa 合同补跑使用 `node --test --test-timeout=5000 --test-reporter=tap server/k2-wiring/test-contract.js`。

## 5. 底线核对与尚未解决的问题

冻结文件在 main、aa、Bot、候选中的 SHA256 一致：

```text
server/ext/license-core.js
fad27abe73448d03627e9dd93952934f3cbdf251d7b3ab58d1fecd56b1747077
```

功能代码差异没有正式版号/下载/依赖配置路径，见 source manifest；没有新增配色，首页只改文字。API 用户开关默认全开；本次未修改现有 `permission-settings.js`、会话准入、快照或控制路径。注销扫掠开关仍需显式 `=1`，测试没有置生产开关或请求 armed 批准；接收端仍必须双钥。删除账号不再调用封禁。没有合并、部署或制作正式安装包。

仍未解决、不得写作验收通过的事项：

1. **真实账号删除适配器不存在**，`delete-account` 明确返回 `BAN_REFUSED` 且未 armed；完整注销不会假报执行完成。这里提供可挑的清理/确认修复，不宣称产品注销全链路已上线。
2. 无生产 MeshCentral、真实用户登录/强退或真实共享会话验收。社交接收端是实际本地进程 + 文件故障注入；会话撤销判定使用真实核心 receipt，但远端强退没有实连。
3. K2 未调用真实外部模型；AI transport 为合成注入或关闭。没有启用 AI 总开关、注入生产钥、验证线上吞吐、多进程会话锁或实际模型服务。
4. 真实 521 分项源账仍未提供；校验器只验结构/冻结汇总/候选状态，不能证明来源真实性，不能销账。31/54/217 不变。
5. main 原有可选 `growth-ledger`、`review-schedule-core`、LEA 签名钥在隔离环境不齐，启动日志有不可用记录；这些不在本批新增范围，没有用假生产凭据掩盖。显式 fixture 解决了本地 guard/presence 的账本前提，未解决真实运行环境配置。
6. 没有 Windows/Android/Apple 包、真机、支付、发版、正式八件编号验收。本次结论仅为这七个候选功能提交的隔离可挑性；**正式验收仍 0/8**。

交付裁决：直接可挑的原件方向为会话撤销、K2、首页三件；社交、反馈、账本三件修后可挑；API 原手册写法拒绝，清洁重做后可挑。最终提供七个独立功能提交，未挑任何原件中的手册密钥写法。
