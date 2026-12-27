# QFRemote 2.4.5 发版门禁清单（W-17 / X-15 仓内可做部分）

> **性质**：config.json、证书、Caddyfile、生产 nginx 配置均不在仓库内，
> 代码层面无法核实。以下步骤**不是代码暂缓**，而是发版时必须在东京
> 服务端（app.qfremote.top）执行的门禁检查；任一不过即不发。
> 执行人：协调人 / 发版执行者。执行后把每项结果（命令输出摘要）
> 贴回发版记录。

## 1. MeshCentral config.json（W-17）

```bash
cat /opt/meshcentral/meshcentral-data/config.json
```

逐项核对（与仓库 `server/nginx/qfremote-proxy` 的反代口径一致）：

- [ ] `cert` 为 `app.qfremote.top`（不得残留已退役的旧 IP 字面量；
      证书名仍为旧 IP 即不过）
- [ ] `agentAliasDNS` 含 `app.qfremote.top`
- [ ] `trustedProxy` 覆盖本机反代（127.0.0.1 / cloudflared 回环）
      ——QF-19：只允许回环/内网地址（127.0.0.1、::1、10/8、172.16/12、
      192.168/16 等内网段），逐项核对每个地址都在回环/内网段内；
      出现任一公网 IP 即不过（否则 X-Forwarded-For 伪造可影响限流/
      审计 IP 归属）
- [ ] `ports`：`8443`（控制台）/ `8444`（注册）/ `8445`（好友）/
      `8446`（论坛/反馈）/ `8448`（ext）/ `8450`（登录垫片）与
      nginx `proxy_pass` 逐一对应，无一错位

## 2. 证书（W-17）

```bash
echo | openssl s_client -connect 127.0.0.1:8443 -servername app.qfremote.top 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates -ext subjectAltName
echo | openssl s_client -connect 127.0.0.1:443 -servername app.qfremote.top 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates -ext subjectAltName
```

- [ ] 两处 CN/SAN 均为 `app.qfremote.top`，无旧 IP
- [ ] 有效期覆盖发版日（2.4.5 发版日 2026-11-10 之后至少 30 天）；
      共享证书下次自动续期为 2026-11-09，已过期的旧 cert 立即换
- [ ] 证书链完整（QF-18）：两处（8443 控制台与 443 入口）`openssl
      s_client` 加 `-showcerts` 均须见到叶证书＋中级证书（两段以上），
      且 `Verify return code: 0 (ok)`；只验叶证书日期不够——缺中级时
      严格校验的客户端会报链断裂，即使叶证书本身未过期也不过

```bash
for port in 8443 443; do echo | openssl s_client -connect 127.0.0.1:$port -servername app.qfremote.top -showcerts 2>/dev/null | grep -E 's:|i:|Verify return code'; done
```

- [ ] 自动续期健康（QF-18）：服务端实际续期机制（以现状为准，不假设
      工具名——先 `systemctl list-timers --all | grep -iE 'cert|acme|renew'`
      或查对应定时任务确认机制）须有一项对得上：续期任务存在且上次
      成功；且 notAfter 距发版日 ≥30 天。到期日在 30 天内、又无成功
      续期记录时即不过——先等续期成功、notAfter 延后，再发版，
      不许带着“快到期且续期没跑过”的证书发版

## 3. nginx（W-17）

```bash
nginx -t && nginx -T
```

- [ ] `nginx -t` 通过（syntax ok / test successful）
- [ ] `nginx -T` 展开配置中 6 个变量（`$qf_has_xid` /
      `$qf_has_sig` / `$qf_has_qfrem` / `$qf_dup_xid` /
      `$qf_console_upstream` 及生产站点的其余变量）定义齐全、无未定义引用
- [ ] 3 个 include 文件均存在且被引用：
      `/etc/nginx/qfremote-proxy-headers.conf` 与生产站点的其余两个
      include（以 `nginx -T` 输出为准逐一核对路径）
- [ ] `server_name` 为 `app.qfremote.top`；`proxy_pass` 上游端口与
      §1 的 ports 逐一对应

## 4. 逐 location 冒烟（W-17）

在服务端本机执行（须带有效控制台会话 cookie 测需鉴权的项；
cookie 只放命令行环境、不落盘、不贴回记录）：

```bash
BASE=https://app.qfremote.top
curl -s -o /dev/null -w '%{http_code} %{url_effective}\n' $BASE/
curl -s -o /dev/null -w '%{http_code} %{url_effective}\n' $BASE/login
curl -s -o /dev/null -w '%{http_code} %{url_effective}\n' $BASE/console-engine/
curl -s -o /dev/null -w '%{http_code} %{url_effective}\n' $BASE/release.json
curl -s -o /dev/null -w '%{http_code} %{url_effective}\n' $BASE/dl/QFRemote-Setup-v2.4.5.exe
curl -s -o /dev/null -w '%{http_code} %{url_effective}\n' $BASE/api/device/resolve
curl -s -o /dev/null -w '%{http_code} %{url_effective}\n' "$BASE/api/device/presence?nodeid=<已知的设备 nodeid>"
curl -s -o /dev/null -w '%{http_code} %{url_effective}\n' $BASE/lock/
```

- [ ] `/`、`/login`、`/console-engine/`、`/release.json`、`/dl/`、
      `/api/device/resolve`、`/api/device/presence`、`/lock/` 逐一返回
      预期状态（未登录的鉴权端点回 401 属预期；404/502/503 即不过；
      `/api/device/presence` 已登录时回 200 且 code 为 ONLINE/STALE/
      OFFLINE 之一）
- [ ] 桥健康检查（QF-20）：`systemctl is-active qfremote-assistbridge`
      为 active；无令牌调桥 `curl -s -o /dev/null -w '%{http_code}\n'
      http://127.0.0.1:18081/status` 回 401（桥在监听且鉴权门活着；
      回 000/404/500 即不过——桥挂了或鉴权门坏了）
- [ ] `/release.json` 实取内容与生成器输出一致：
      `node server/ext/make-release-json.js --check <线上取回的 release.json> <exe> <apk> --require-signature`
      （见 `server/ext/make-release-json.js` 的 `--check` 模式）

## 5. release.json 翻牌（W-15，翻牌由协调人做）

```bash
node server/ext/make-release-json.js \
  --exe  QFRemote-Setup-v2.4.5.exe \
  --apk  QFRemote-v2.4.5.apk \
  --version 2.4.5 \
  --min-usable 2.4.5 \
  --sign-key "$QF_RELEASE_SIGN_KEY_FILE" \
  --out server/meshcentral/public/release.json
```

> QF-17：`--min-usable` 必传（生成器不再默认等于 version）。不抬强更线
> 时传旧版本号（如 `--min-usable 2.4.4`），与 §5.3 条件口径一致。

`QF_RELEASE_SIGN_KEY_FILE` 由发版负责人指向安全保管的已批准签名私钥文件。私钥留在签名环境。

```bash
node server/ext/make-release-json.js --check \
  server/meshcentral/public/release.json \
  QFRemote-Setup-v2.4.5.exe QFRemote-v2.4.5.apk --require-signature
```

正式发布使用工具内置的客户端信任公钥验签。`--verify-key` 仅供隔离测试与明确批准的密钥轮换使用。
若保持较低的强更线，校验另加 `--allow-min-usable`。`--require-signature` 仍须保留。

- [ ] 生成后自校验通过，发布前严格验签通过（size、sha256 和已批准签发身份）
- [ ] `minUsable` 抬到 `2.4.5` 的条件已满足：App 线 A-1～A-4 通过
      （见深查报告 §5.3；条件不满足时 minUsable 不抬，仍发 2.4.5 包）
- [ ] 官网下载包同步换成新版并真点下载验收：
      大小＋指纹＋包内版本号都等于新版；官网与网页版缓存标记
      （`?v=` / UI 版本号）同步换新，网页版内无旧版文件引用
