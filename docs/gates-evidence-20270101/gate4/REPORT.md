# 第四门反馈隔离全链（2027-01-01）

正式仍 0/8，未合 main、未部署生产、未开公开表单生产开关、不露真实邮箱。
基线锁定头 e3e4d310，分支 candidate/gate4-feedback-20270101。
控机通道：未用控机（本机回环隔离），内置/桥均未用，无需切回。无注入样本。

## 缺件当场修
1. **feedback 目录整目录丢失**：锁定头 mount-candidates 引
   `./feedback/wiring.example.js`，但 `server/ext/feedback/` 五件
   （core/form-adapter/8451-adapter/wiring/reorganize）在网页合并树丢失，
   挂载恒 error、relay=null、注销 purge 不可用。已从整合候选 d779f916
   原样恢复五件。
2. **502 明示**：relay 转发失败原回 200 ok:true。改 HTTP 502 +
   `ok:false, code:RELAY_FAILED, relayStatus:relay-failed`，三字段同号
   编号不变；表单适配层认 502 同号保留查询，不冒充已受理。
3. **公开表单接线候选**：官网帮助页 #contact 加表单（内容/联系方式/
   平台/版本）+ `website/official/assets/feedback-form.js` 只 POST 同源
   `/api/feedback`；服务端开关默认关，关时明示暂未开放；502 明示转发
   未成功保留编号。公开资产无邮箱地址。页面保留「暂未开放」文案与
   现有官网测试口径一致，生产开表单仍待批准。

## 隔离全链实证（test-gate4-chain.cjs 19/19 PASS）
表单适配 submit -> mount /api/feedback -> 落盘 feedback.jsonl ->
台账 feedback-ledger.jsonl -> 8451 契约 relay（Bearer+Idempotency-Key）
-> 本地 SMTP 真协议投递 -> maildir 收件箱 .eml。
- 编号五处一致：响应 displayId = 落盘 id = 台账 reference =
  relay reference/Idempotency-Key = 邮件头 X-QFRemote-Feedback-Id
  与正文编号。
- 同号查询（claimToken）found、relayed-same-id。
- relay 失败：HTTP 502、RELAY_FAILED、三字段同号、适配层保留编号、
  收件箱零新邮件；relay 恢复补发同号进收件箱（第二封同号）。
- 表单默认关新实例：403 FEEDBACK_FORM_CLOSED、零落盘。
- mount state.feedback=true、feedbackPurge=true（恢复后）。
证据：evidence/gate4-chain.txt。

## 相邻回归
- product-session feedback.test / feedback-http.test：pass、fail 0。
- ext test-deletion-feedback：4/4 PASS。
- feedback 目录与表单资产 node --check 全过。

## 残余（如实）
- 真收件箱为隔离 SMTP maildir，非生产邮箱；生产 env 注入、relay 开关、
  真收件确认、公开表单生产开启仍待批准，未部署。
- webhook 对端/secret/探针等级/G7 保留未定（既有口径不变）。
- 官网表单未做浏览器渲染验证（静态接线 + 适配层真跑）。
