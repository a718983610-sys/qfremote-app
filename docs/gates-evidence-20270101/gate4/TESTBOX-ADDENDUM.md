# 第四门补证：授权测试箱同号见证（2027-01-01）

正式仍 0/8，未合 main、未部署生产、未开公开表单、未用生产邮箱。
分支 candidate/gate4-feedback-testbox-20270101，头 fce5f324，
基于 candidate/gate4-feedback-20270101 头 4586f65f，已推远端
（ls-remote 核对一致）。
控机通道：未用控机（本机回环隔离），内置/桥均未用，无需切回。
无注入样本。

## 隔离授权测试箱见证（20/20 PASS）
脚本 server/ext/feedback/test-gate4-testbox-witness.cjs，
口径 server/ext/feedback/TESTBOX-WITNESS.md。
授权测试箱 gate4-testbox@qfremote.test（保留域；真实域拒绝启动
exit 2 已实测）。relay 与 SMTP 两层只认授权地址。

同号编号 95fef0c6-8183-498e-be9f-8b1759f5d064，逐腿一致：
表单显示号 = 响应 id/feedbackId/reference（HTTP 200,
relayed-same-id）= 落盘 feedback.jsonl id = 台账
feedback-ledger.jsonl reference（relay-accepted）= relay
reference/Idempotency-Key（Bearer 在场，to=授权测试箱）=
测试箱 .eml 头 X-QFRemote-Feedback-Id 与正文反馈编号
（To=授权测试箱，SMTP RCPT 仅授权地址）= 同号查询 displayId。
WITNESS_JSON allLegsSameId:true，含落盘/台账/邮件 sha256，
见 gate4-testbox-witness.json 与 gate4-testbox-witness-run.txt。

- 非授权收件人直探 relay：403 TESTBOX_RECIPIENT_NOT_AUTHORIZED，
  零新邮件。
- relay 失败：HTTP 502 RELAY_FAILED 三字段同号
  （57692d3e-8201-4b2b-8d1d-42f87f87306f），零新邮件；
  恢复补发同号进测试箱。

## 相邻回归
- test-gate4-chain.cjs 19/19 PASS（表单默认关 403、公开面无邮箱）。
- test-deletion-feedback 4/4；product-session feedback +
  feedback-http 20/20，fail 0。

## 真实授权非生产邮箱腿（如实，未完成回读）
已把同一编号 95fef0c6-8183-498e-be9f-8b1759f5d064 的测试邮件
交 Muse Mail worker 投递 Muse 自有邮箱 a2625383536@muse.ai
（授权非生产测试箱，非站长个人/生产邮箱）。截至回报时
muse-mail messages list 未见该邮件发出/收件记录（可能待审批或
worker 未处理），故不报已送达、不报已回读。父线收到 mail
结果后须回读收件箱核对主题/正文编号，再补记邮件 id 与时间；
在此之前真实邮箱腿按未证处理，隔离测试箱见证独立成立。
