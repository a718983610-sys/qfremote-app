# 第四门补证：真实授权邮箱读回腿（2027-01-02，进行中，未证）

正式验收现 1/8（仅第七门过），第四门仍 HOLD。未合 main、未部署
生产、未开生产反馈表单、未改冻结件/版号/下载清单。Apple 排除。
控机通道未用。无注入样本。

## 先查旧同号邮件（95fef0c6-8183-498e-be9f-8b1759f5d064）

2027-01-02 10:44 CST 查 Muse Mail（Muse 自有邮箱，非站长真实
邮箱）：只有一封 OUTBOUND 记录，id 1494635537074033，
thread 1494635530407367，2027-01-01 13:25:46 CST 创建，
delivery_status=SUBMITTED，主题与正文编号均为
95fef0c6-8183-498e-be9f-8b1759f5d064，收件为 Muse 自有邮箱。
线程 has_inbound=false，收件箱无入站副本。故旧邮件只有发出记录，
没有实际收件读回，不算真实送达证据。

## 本轮同号重走（新编号 5aac5d6d-38d8-4335-bc24-2e5632a156fa）

基线 candidate/gate4-feedback-testbox-20270101 头 fce5f324，
脚本 run-readback.cjs（本目录），开关只在本隔离进程注入，
生产默认关不变。授权非生产测试箱为 Muse 自有邮箱的点变体地址
a262.5383536@muse.ai（连接器文档：点/连字符变体同属该邮箱）。

2027-01-02 10:44:02 CST phase1：
- 表单提交响应 id/feedbackId/reference =
  5aac5d6d-38d8-4335-bc24-2e5632a156fa；
- 落盘 feedback.jsonl id 同号，sha256
  07b9ef66406f2d523601fc81bb13b7375d9eb3a3e1f414878b75081cea26bc58；
- 台账 feedback-ledger.jsonl reference 同号
  （submitted → relay-attempt → relay-failed/MAIL_HANDOFF_PENDING），
  sha256 a77f6a605ac8ff9b44002c5d01fa967dd90bc408ac4881a27297545f50d3da94；
- relay payload reference 同号、to=授权测试箱，见 relay-payload.json；
- 未授权收件人探针 403 TESTBOX_RECIPIENT_NOT_AUTHORIZED，零投递。
- relayStatus 如实记 relay-failed（待邮件投递），不冒充已受理/送达。

同号测试邮件已交 Muse Mail worker 投递授权测试箱，主题
[QFRemote gate4 mailbox readback] 5aac5d6d-38d8-4335-bc24-2e5632a156fa，
正文含反馈编号与 X-QFRemote-Feedback-Id 同号行。
截至 2027-01-02 11:03 CST，muse-mail messages list 仍只有旧
3 封 OUTBOUND，无本轮发出记录、无入站副本。邮件投递与入站读回
尚未发生，真实邮箱腿仍未证，第四门维持 HOLD。

## 读回后收尾步骤（待投递出现）

1. messages list 出现入站副本后，messages get 读回核对主题、
   正文反馈编号、X-QFRemote-Feedback-Id 三处同号，记录邮件 id、
   thread id、时间、发件/收件脱敏。
2. 跑 run-readback.cjs phase2 <编号> <入站邮件id>，同号 retryRelay
   把台账补记 relay-accepted（providerId=入站邮件 id）。
3. 把读回原件脱敏入本目录，更新本文件，再送噜噜复审。
在此之前不得宣称真实送达或第四门通过。
