# W6 漂移 8 处处置登记（2026-12-12）

基线：3.0 d0a08ed；W6 分支 05649fa 已把 #5/#6/#7 共 9 hunk 移植到 3.0 候选。
本分支 ci/parent-w6-20261212 承接该提交，node --check 两 JS 通过。未部署生产。

| # | 路径 | 处置 | 理由 |
|---|---|---|---|
| 1 | server/ext/ai-config.json | 受控偏离 | 生产 enabled=false 为受控运行要求，仓库 true 永不进生产；2026-12-12 生产另加 imageModEnabled=true 单独开头像审核，其余 AI 通道保持关。配置分离长期治理待做，不以改仓库值清零。 |
| 2 | server/ext/license-pages.js | 受控偏离（待裁） | live 与 3.0 为不同态，来源批准/部署原件缺口未齐（W6 报告 D02）；不覆盖 3.0 第四态，维持现状待 GPT 再裁。 |
| 3 | server/ext/orders-core.js | 受控偏离（待裁） | 同上 D03：配套 ledger/queue/routes 同版身份与业务验收未齐，整件采用会造假进度。 |
| 4 | server/ext/page.js | 受控偏离（待裁） | 同上 D04：历史批准链与浏览器回归未齐。 |
| 5 | server/ext/server.js | 已清（候选） | 4 hunk 已移植 05649fa；合入 3.0 本体随 D3/W5 门禁，未部署。 |
| 6 | server/friends/server.js | 已清（候选） | 4 hunk 已移植 05649fa；同上。 |
| 7 | server/nginx/qfremote-proxy | 已清（候选） | /terms+/privacy 13 行已移植 05649fa；政策静态资产与生产探针随发版验。 |
| 8 | server/webapp/app.js | 已清（main/生产）+ 3.0 受控缺失 | 2.4.4 单体 app.js 2026-12-12 四批+PDF31项修复已同步 main 并部署生产，main 与生产一致；3.0 为模块化结构无此文件，属设计缺失不创建假文件。 |

结论：8 处中 4 处已清（#5#6#7 候选、#8 main/生产），4 处受控偏离登记（#1 配置、#2#3#4 待裁）。漂移巡查口径的清零须待合入与生产巡查复跑，不在本分支冒认。
