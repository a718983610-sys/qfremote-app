# 3.0 独立反馈进程

替代 12 号清单的无查箱启动方式。未接生产、未验证真实 Gmail。父线批准后才操作生产。运行时需要 Node 24 和带 SSL 的系统 Python 3。使用专门服务账号，不与好友或登录服务共进程。

1. 站长在机上通过密钥管理器写入绝对路径文件，属主为服务账号，权限 0600，父目录 0700。JSON 仅含 mailbox 和 appPassword 两项，分别是 Gmail 地址与去空格的 16 位应用专用密码。不要进命令行、工单、日志或仓库。确认该账号允许 IMAP 和 SMTP。
2. 把 FEEDBACK_FILE 指向文件路径，SITE_ORIGIN 设为实际表单 HTTPS 源，无结尾斜杠。以下第一条只验证配置，第二条以前台方式运行，交给独立进程管理器。两条均在解包目录执行。

```sh
node server/product-session/feedback-gmail.cjs "$SITE_ORIGIN" "$FEEDBACK_FILE" --check
node server/product-session/feedback-gmail.cjs "$SITE_ORIGIN" "$FEEDBACK_FILE"
```

3. 使用 server/nginx/qfremote-proxy 的精确路径 /api/qfr-feedback/v1，要求在受信 HTTPS 终结点设置 Host 与 X-Forwarded-Proto。源站仅回环 8449，不信浏览器自报转发头。先 nginx -t。只接文本，图片未通过重编码策略时拒绝。
4. 首次 202 RECEIVED 只说明 SMTP 接收。保持正文与 UUID 不变，按 Retry-After 再提交。只读 INBOX 查询需精确命中唯一服务端随机标记及同一编号，明确 ok、inbox 且编号一致才返回 200 DELIVERED。假编号、空结果、多结果、超时、撤销应用密码均不得显示送达。进程重启会失去内存去重记录，切换前先排空请求，避免重投。
5. 记录脱敏时间、版本、同一编号、首发与复查状态、收件箱实证，屏蔽联系地址与所有秘密。回退时撤下该精确路由、停独立进程，站长撤销专用密码，保留原站与好友服务。
