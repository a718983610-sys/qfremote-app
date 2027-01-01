# 第四门反馈：授权测试箱同号见证（候选，未部署）

正式仍 0/8。未合 main、未部署生产、未开公开表单生产开关、
未使用生产邮箱、公开面不露真实邮箱。

## 见证什么

一条反馈从表单到邮件，编号逐字一致：

表单显示号 = 响应 `id`/`feedbackId`/`reference` = 落盘
`feedback.jsonl` 的 `id` = 台账 `feedback-ledger.jsonl` 的
`reference` = relay 请求 `reference` 与 `Idempotency-Key`
（Bearer 在场）= 测试箱邮件头 `X-QFRemote-Feedback-Id` 与正文
「反馈编号」= 同号查询 `displayId`（`relayed-same-id`）。

另证：relay 失败回 HTTP 502 `RELAY_FAILED` 且三字段同号不变、
零新邮件，恢复后补发同号进测试箱；非授权收件人直探 relay 回
403 `TESTBOX_RECIPIENT_NOT_AUTHORIZED`、零投递。

## 授权测试箱口径

- 测试箱 = 被明确授权收测试反馈的非生产收件箱。本仓隔离见证用
  回环 SMTP 测试箱（真 SMTP 协议落 `.eml`），授权地址由
  `QFR_FEEDBACK_TESTBOX_TO` 指定，默认 `gate4-testbox@qfremote.test`。
- 脚本只接受 `.test`/`.invalid`/`.local` 保留域；给真实域直接
  拒绝启动（exit 2），防误投生产或真人邮箱。
- relay 桩与 SMTP 两层都只认授权地址：非授权 `to` 403、
  非授权 RCPT 550，均零落盘。
- 真实授权非生产邮箱（运维自有测试箱）的投递不在隔离脚本内
  冒充：须由持有该邮箱的一方用真实发信通道投递同一编号、再
  回读收件箱核对主题/正文编号，并把回读结果（邮件 id、时间、
  编号）附在见证记录后。生产邮箱、站长个人邮箱不作测试箱。

## 怎么跑

```sh
node server/ext/feedback/test-gate4-testbox-witness.cjs
# 可选：QFR_FEEDBACK_TESTBOX_TO=other@qfremote.test node ...
node server/ext/feedback/test-gate4-chain.cjs   # 前一轮 19/19 全链
```

脚本只在本隔离进程内打开表单/relay 开关（env 注入），进程退出
即消失；生产默认关不变。输出 `WITNESS_JSON` 一行，逐腿列出
提取到的编号与落盘/台账/邮件 sha256，可独立复核
`allLegsSameId:true`。

## 残余（如实）

- 隔离见证证明同号链与测试箱守门，不等于生产 relay 已开、
  不等于公开表单已开；生产 env 注入、relay 开关、公开表单
  生产开启仍待批准。
- 真实邮箱回读见证与隔离见证分开记录，不互相冒充。
