# 桥回执增量、宿主安装与分验

接 `5c9d492`。父线说明扩展服务已在东京，native 登录装配是 ready，Pro 票端点在线上。本文件只写这一轮还能在仓库里做完的步骤。本分支没有在东京执行这些命令，没有真机结果。正式仍是 0/8。不要把占位结果写成通过。

这一轮不覆盖扩展文件，不重启 `qfremote-ext.service`，不重启 `qfremote-register.service`，不重启登录垫片，不重启好友。不改 `server/friends/friends.html`。不设 `QFEXT_ACCOUNT_DELETE_EXECUTE=1`。不新写 systemd 单元。权益秘密已经在父线那边注入的，不要为了这一轮重新生成，也不要打印。

12 号文档第 2 节的整表不是这一轮的步骤。不要重拷那 17 个未改文件。`qf-host-receipt.js` 不要拷进 `$BRIDGE_SRC`，也不要拷进 `/opt/qfremote-ext`。

## 1. 只换 bridge.js 和 kvm.js

在仓库检出里做。`$BRIDGE_SRC` 必须是父线已经确认的那一个生产桥目录，令牌信封仍是 `tokens`。对不上就停。备份放在 `$BRIDGE_SRC` 外面，不要放进 `/opt/qfremote-ext`。

```
set -euo pipefail
test -n "$BRIDGE_SRC"
test -f "$BRIDGE_SRC/bridge.js"
test -f "$BRIDGE_SRC/kvm.js"
KEEP="connect-session.js config.js tokens.js audit.js notify.js replay.js frame-assembler.js mc-session.js session-channels.js bridge-grant.js stream-bridge.js direct-lane.js ws-client.js ai-fast-routes.js fast-lane-gate.js fast-session.js frame-plane.js"
BEFORE=$(mktemp)
for f in $KEEP; do sha256sum "$BRIDGE_SRC/$f"; done | sort > "$BEFORE"
BAK=$(mktemp -d)
cp -a --preserve=mode "$BRIDGE_SRC/bridge.js" "$BAK/bridge.js"
cp -a --preserve=mode "$BRIDGE_SRC/kvm.js" "$BAK/kvm.js"
node --check server/assistbridge/src/bridge.js
node --check server/assistbridge/src/kvm.js
install -m 0644 server/assistbridge/src/bridge.js "$BRIDGE_SRC/bridge.js"
install -m 0644 server/assistbridge/src/kvm.js "$BRIDGE_SRC/kvm.js"
chmod --reference="$BAK/bridge.js" "$BRIDGE_SRC/bridge.js"
chmod --reference="$BAK/kvm.js" "$BRIDGE_SRC/kvm.js"
node --check "$BRIDGE_SRC/bridge.js"
node --check "$BRIDGE_SRC/kvm.js"
cmp server/assistbridge/src/bridge.js "$BRIDGE_SRC/bridge.js"
cmp server/assistbridge/src/kvm.js "$BRIDGE_SRC/kvm.js"
AFTER=$(mktemp)
for f in $KEEP; do sha256sum "$BRIDGE_SRC/$f"; done | sort > "$AFTER"
cmp "$BEFORE" "$AFTER"
test ! -e "$BRIDGE_SRC/qf-host-receipt.js"
echo "bak $BAK"
```

`cmp "$BEFORE" "$AFTER"` 失败，或 `node --check` 失败，就用 `$BAK` 把两份盖回去，不要重启。

记下生产桥的 pid。`tr '\0' '\n' < /proc/$BRIDGE_PID/cmdline` 只看启动命令，不要打印 environ。只停这一个 pid，再用原来的同一条命令、同一个工作目录拉起。不知道原来怎么拉起的，就停，不要新起一份，不要给桥新造单元名字。不重启 `qfremote-ext.service`。不重启 `qfremote-register.service`。不重启登录垫片。不重启好友。

重启前记下扩展、注册、好友的 pid。重启桥之后这三个 pid 必须还是原来的。

回滚只盖 `$BAK/bridge.js` 和 `$BAK/kvm.js`，再只重启刚才那个生产桥。不要动扩展。

## 2. 宿主发送端安装和更新

`$HOST_MODULE_DIR` 由父线写在主机笔记里，必须是被控电脑上 MeshAgent 确认会加载的模块目录。笔记不提交。空着、相对路径、等于 `$BRIDGE_SRC`、落在 `/opt/qfremote-ext`，命令都会拒绝。拒绝就停，不要猜目录。

```
set -euo pipefail
test -n "$HOST_MODULE_DIR"
test -d "$HOST_MODULE_DIR"
node --check server/assistbridge/host/qf-host-receipt.js
node server/assistbridge/host/install-host-receipt.js \
  --src server/assistbridge/host/qf-host-receipt.js \
  --dest "$HOST_MODULE_DIR" \
  --bridge-src "$BRIDGE_SRC" \
  --ext-dir /opt/qfremote-ext
```

成功时标准输出是一行 JSON，里面 `ok` 为 true，`loaded`、`hooked`、`executed`、`receipt` 都是 false。`action` 第一次是 `installed`。这行不是回执，没有 `qfHostReceipt`。旁边的 `qf-host-receipt.stamp.json` 同样是 `loaded: false`。拷贝本身不是已执行。

更新再跑同一条命令。字节没变时 `action` 是 `unchanged`。字节变了是 `updated`。两种结果印章仍然是 `loaded: false`。不要因为文件已经在目录里就把 `hooked` 或 `executed` 改成 true。

被控进程要自己 `require` 这份文件。`tryInstall` 的 `hooked` 为 false 时，还没有桌面帧入口，必须由父线在确认的加载点调用返回的 `deliver`。没有调用就停。`injectInput` 只有操作系统接受了这次输入才返回 `{executed:true}`。`SENT_ACCEPTED` 和 `{ok:true}` 发出去的是 `rejected`。这一步不重启东京的桥，不重启 `qfremote-ext.service`。

## 3. 负测先做：普通 403 和有效 Pro 分开

本文件没有真机结果。下面是父线在真机上逐条看的期望。没有宿主 `executed` 回执时，不要把任何一条记成成功。普通快照不读权益秘密，不等 200 毫秒。

秘密没注入或短于 16 时，下面带票的请求是 503 `ENTITLEMENT_UNAVAILABLE`，`fallback` 为 `snapshot`，`fast` 为 false。秘密已经在的，负测才是 403。

对同一个普通会话，按这个顺序。把响应码和 `code` 记在笔记里，不要贴票、API 秘密或令牌。

1. `POST /session/:id/fast/open`，不带 `x-qfr-entitlement`。期望 403 `FAST_LANE_PRO_REQUIRED`，`fallback` 为 `snapshot`，`fast` 为 false。
2. 只加请求头 `x-pro: 1`，正文 `{}`。仍然 403 `FAST_LANE_PRO_REQUIRED`。
3. 正文 `{"proActive":true}`，仍然没有有效票。仍然 403 `FAST_LANE_PRO_REQUIRED`。
4. 把旧令牌字符串放进 `x-qfr-entitlement`。仍然 403 `FAST_LANE_PRO_REQUIRED`。
5. 过期 `proUntil`、已撤销、或签名被改过的票。过期和坏签名是 403 `FAST_LANE_PRO_REQUIRED`。撤销是 403 `FAST_LANE_REVOKED`。都是 `fast: false`。
6. 普通 `POST /session/:id/ai/op` 做一次点击。没有宿主 `executed` 时不是 200，`fast` 为 false，`code` 不是成功。响应时间不得因为快速通道的 200 毫秒期限被拉长。仓库负测锁的是：snapshot 档不挂这个定时器，fast 档没有消息才是 `timeout`。

然后才用有效 Pro，换一个 Pro 会话，不要和上面的普通会话混用同一条记录：

7. 扩展上的 `POST /license/api/self-api-key/entitlement` 只在父线自己的 API 秘密核验之后发卡。响应里可以有票，不能回显 API 秘密。票不要写进 git。
8. `POST /session/:id/fast/open`，头 `x-qfr-entitlement` 放这张票。期望 `fast: true`。正文 `{"transport":"snapshot"}` 时 `video` 为 false，码是 `SNAPSHOT_NOT_VIDEO`。这不是实时视频。
9. `POST /session/:id/fast/input` 在被控端还没送出 `qfHostReceipt` 且 `status` 为 `executed` 时，不是 200。缺消息是 `timeout`，不是成功。`SENT_UNCONFIRMED` 和 `SENT_ACCEPTED` 只表示传输。`RECEIPT_NOT_HOST` 不是已执行。
10. 普通会话再做一次 `ai/op`。仍是 `fast: false`，速度仍是原来的快照，不因为旁边有 Pro 会话而等待 200 毫秒。

仓库里对应的负测是 `server/assistbridge/tests/device-fast-negative.test.cjs`。它没有连接真机。

## 4. 这一轮做不了、不能写成完成的

- 官网 17 个图位仍以 `08-shot-slots.md` 为准，状态仍是待新版实拍。本轮不放图。
- Windows 三件仍是 `PENDING_PARENT_B2`。CI 预期 `BLOCKED_PREBUILD`，日志里是 `control.ashx` 和 `meshcentral`。不要改占位 SHA。
- 安卓同提交包这一轮没有做。
- 被控目录没被父线写进笔记之前，宿主文件不能算装上。`loaded: false` 不能改成 true。
- 正式 0/8。
