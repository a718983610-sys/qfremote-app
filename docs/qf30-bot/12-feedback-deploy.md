# 反馈表单独立部署清单

本清单只给父线。本分支没有把表单接到公网，没有填写真实邮箱、密钥或口令，没有把官网表单打开。正式八项仍是 0/8。L1、L2 截图父线拍，这里不放图。不要写成已经上线，也不要写成已经开放。

## 现在的代码

- 收件逻辑在 `server/product-session/feedback.cjs`。路径常量 `PATH` 是 `/api/qfr-feedback/v1`。
- `createFeedback({ origin, deliver })` 要求调用方自己传入 `origin`（必须是 `https:` 源）和 `deliver`。仓库没有生产邮箱，也没有在本分支启动这个进程。
- 凭证文件如果要用，走 `loadFeedbackCredential(绝对路径)`。文件必须是当前用户或 root 所有、权限不包含 group/other（`mode & 0o077 === 0`）、不超过 4096 字节。JSON 只允许四个字符串字段：`apiKey`、`origin`、`recipient`、`relayUrl`。读失败只抛 `FEEDBACK_CREDENTIAL_REFUSED`，不要把路径或密钥打进日志。
- 成功送达的响应码是 `DELIVERED`，并且 `deliver` 的确认和 `confirmInbox` 必须同时证明同一回执 `id` 已进收件箱（`proof.id === id && proof.inbox === true`）。超时、中止、确认对不上，都走未送达，页面不得显示已送达。
- 官网 `/help/#contact` 必须继续是关闭态。页面不得出现真实邮箱，不得把未收到回执显示成已送达。

## 监听地址

父线在自己的主机笔记里填写，不要写进 git：

| 项 | 父线填写 |
| --- | --- |
| 监听地址 | （空着，例如只绑 127.0.0.1 的端口。不要猜公网地址。） |
| 工作目录 | （空着。不要和 `/opt/qfremote-friends` 放在同一进程。） |
| 凭证文件绝对路径 | （空着。权限 0600。内容不进 git，不进工单。） |
| 回执目录 | （空着。部署前先备份这个目录。） |
| 进程怎么停 | （空着。只停这一个 pid 或这一个单元。没有单元就不要新发明一个名字。） |

## 部署前逐项

1. 打开 `server/product-session/feedback.cjs` 和官网 `/help/#contact`。确认页面没有邮箱地址，表单不能提交，或提交后只得到“未开放”。
2. 把上表四格填在主机笔记里。笔记不提交。
3. 备份凭证文件和回执目录：`cp -a <回执目录> <回执目录>.bak-<旧SHA>`，凭证同样复制一份。备份留在服务器。权限不要放宽。备份里如果有邮箱或密钥，不进 git。
4. 用一笔测试提交核对三件事必须一致：响应里的回执 `id`、回执目录里的同一 `id`、页面上显示的同一 `id`。对不上就停，不要显示已送达。
5. 再做三笔负例，页面都不得出现已送达：请求超时、同一 `id` 再提交一次、`deliver` 返回了但收件箱确认不是 `inbox: true`。
6. 第 1 到第 5 项没做完，不准把表单接进生产，也不准改帮助页把表单写成已经开放。

## 上线时

- 只启动或重启父线笔记里写下的那个独立反馈进程。
- 不要为了表单重启 `qfremote-ext.service`、`qfremote-register.service` 或好友服务。
- 不要改 `server/friends/friends.html`。
- 不要 `nginx -s reload`，除非父线单独确认帮助页这次也发，并且站点根指向那份文件。帮助页文案这次不改成开放。

## 验

- 帮助页仍无邮箱，联系段仍是关闭态。
- 一笔成功测试：响应 `id`、回执目录、页面三处相同，页面写的是收到的那一个编号，不是“已送达”占位句，除非收件箱确认确实是 `inbox: true`。
- 超时、重复、确认失败三笔都不显示已送达。
- `systemctl` 或 `ps` 里好友进程的 pid 与部署前相同。

## 回滚

- 只停独立反馈进程。恢复 `<回执目录>.bak-<旧SHA>` 和凭证备份。
- 官网帮助页保持关闭文案。不需要回滚好友页，也不要重启好友服务。
- 回滚后重复“验”的第一项和一笔失败提交。失败提交仍不得显示已送达。

## 照单执行

默认命令不读凭证。先在检出里确认它仍是关闭的，再单独启动带凭证的回环进程。凭证文件由父线在服务器上现写，绝对路径，模式 0600，JSON 只有 `apiKey`、`origin`、`recipient`、`relayUrl` 四个字符串。内容不进 git，不进工单。`origin` 必须是 `https:` 源。下面用 `$FEEDBACK_CREDENTIAL` 代表那个路径。

```
set -euo pipefail
node --check server/product-session/standalone.cjs
node --check server/product-session/feedback-standalone-launch.cjs
node --check server/product-session/feedback.cjs
```

先跑默认入口，确认反馈仍是 503 `FEEDBACK_NOT_CONFIGURED`。它只听 `127.0.0.1`，端口默认 8449，可用 `QFPRODUCT_PORT` 改端口，不能改地址。

```
QFPRODUCT_PORT=8449 node server/product-session/standalone.cjs
```

另开一条命令：

```
curl -sS -D- -o /tmp/qfr-feedback-body -X POST http://127.0.0.1:8449/api/qfr-feedback/v1
```

响应必须是 503，正文 `code` 是 `FEEDBACK_NOT_CONFIGURED`，不能是 `DELIVERED`。然后只停这个 pid。不重启 `qfremote-ext.service`。不重启 `qfremote-register.service`。不重启登录垫片。不重启好友。不改 `server/friends/friends.html`。

凭证写好并且 `stat` 的权限不含 group/other 之后，才用受信启动器。这条命令不传入 `confirmInbox`，所以不会返回 200 `DELIVERED`。

```
node server/product-session/feedback-standalone-launch.cjs --credential "$FEEDBACK_CREDENTIAL" --host 127.0.0.1 --port 8449
```

标准输出应含 `QFPRODUCT_FEEDBACK_LISTEN 127.0.0.1:8449 delivered=false`。`--host` 不是 `127.0.0.1` 或 `::1` 时进程拒绝启动。相对路径的凭证拒绝启动，错误是 `FEEDBACK_CREDENTIAL_REFUSED`，日志里没有路径和密钥。

负测按这个顺序，页面和响应都不得是 `DELIVERED`：

1. 不带 `origin`、`host`、`x-forwarded-proto` 的 POST 是 403 `ACCESS_DENIED`。
2. 中继不是 202，或中继超时，是 503 `NOT_DELIVERED` 或 409 `STILL_PROCESSING`。都不是送达。
3. 同一 `id` 换正文再提交，是 409 `INVALID_RECEIPT`。
4. 即便父线后来在自己的受信进程里传入 `confirmInbox`，也只有 `proof.id` 相同且 `proof.inbox === true` 才是 200 `DELIVERED`。`inbox: true` 对不上、查询超时、或查询抛错，仍是 202 `RECEIVED`，不是送达。默认这条命令没有 `confirmInbox`。

官网帮助页 `#contact` 继续写着「官网反馈表单尚未开放」。不要改这句，不要 `nginx -s reload`。不要把这个回环进程指到公网。正式仍是 0/8。

