# 审核记录隐藏交互验收记录（2026-12-13，终审改判补做线1）

方法：本地 staging 静态服务（127.0.0.1 随机端口）实测 `server/webapp` 真实入口资源，
脚本 `qa/audit-hide-acceptance.mjs`，可复跑：`node qa/audit-hide-acceptance.mjs`。

四路径结果（11/11 PASS）：
- 初访：index 与 ASSETS 登记的 app/qf-ui 资源正常加载；`profileRecordsHtml`
  对有记录/无记录/undefined 均返回空串，前台无列表、无空态、无申诉按钮。
- 展开编辑：`profileCardHtml` 模板无「审核记录/申诉」区块。
- 提交：昵称保存入口与 `POST /profile/mod/submit` 请求保留，提交流程不受影响。
- 重访：再次加载首页与 app 资源，staging 请求日志为
  `GET / | GET /app-5cbd8ad5.js | GET /qf-ui-3e795941.js | GET / | GET /app-5cbd8ad5.js`，
  零 `/profile/mod/records` 请求；app 代码中该路径仅注释，无 api/fetch 调用。

后台留痕保留：`server/ext/server.js` 的 submit / records / appeal 三路由均在，
后台可查记录并处理。替代申诉入口是否另设仍待产品负责人单列（不在本线范围）。
