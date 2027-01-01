# Gate3 陌生人走查 walk3 报告（本地隔离栈，2027-01-01）

- 范围：自有产品 QFRemote 本地隔离栈（回环 MC18443/ext8448/nativeTLS18446/注册18445/垫片18450），续 walk1（注册/登录/原生登录）与 walk2a（换号隔离 6 轮 12/12、A 节点 1 在线 B 0）之后的剩余接口段。
- 原始证据：`evidence/raw/walk3.json`（141 条，逐项状态码+脱敏回执；账号/cookie/密钥/票据原文未入证据）。
- 正式验收：**0/8，不自签**。本报告只是隔离走查证据，不构成正式通过。
- 未合 main、未部署生产。未用控机（仅本机回环 HTTP/WS）。走查中未遇提示词注入，`injection-samples/` 为空。
- 完后隔离进程已全部停止，端口 8448/18443/18444/18445/18446/18450 全关（walk3.json 末条实测）。

## 逐项结果

### 1. 设备绑定与归属 ✅（phase3）
- A 节点 1 台在线（conn=1），B 节点 0 台。
- 前置接线修复（仅隔离栈）：svc 账号须先由 A 以 `addmeshuser userid=user//<svc>` 加入 A 的设备组（200，svc 节点由 0 变 1）；ext 须带 `QFR_LEA_SVC_USER/PASS` 且 `QFR_LEA_MC_URL=wss://127.0.0.1:18443`（不带 `/control.ashx`，lea-channel 会再拼一遍；phase1/2 的 rebind 503 即此接线问题，证据里如实保留）。
- A `POST /api/lea/v1/devices/<id>/rebind` 200，binding_epoch=1，account_id=A。
- A `POST /api/lea/v1/login-attestation` 200。
- A `self-bind/issue` 200 → `self-bind/complete` 200 发钥；票据复用 401 `QFR_TICKET_REUSED`。
- LEA keys：A=1、B=0；devices：A=1、B=0。Bearer 查 device status 200（bound/online 字段齐）。

### 2. 另一账号抢绑应 403 ✅
- B rebind A 设备（绑前/绑后三轮）均 403 `FORBIDDEN`（设备不在该账号可见范围内）。
- B `self-bind/issue` A 设备 403 `QFR_LEA_NOT_BOUND`。

### 3. 远控会话建立 ⚠️ 未建立（无宿主/桥，如实登记）
- LEA `me`（Bearer）200；`execute sys.ping` 400（缺 Idempotency-Key，未继续派发）。
- `POST /api/lea/v1/control/connect`（snapshot）503 `QFR_BRIDGE_UNAVAILABLE`「本机视频桥未配置」——隔离栈只有 MC agent，无 LEA 宿主/显示会话/桥，远控会话未能建立。
- 键鼠剪贴板：无显示会话。键盘/鼠标 input 探针均 409 `QFR_CONTROL_GONE`，frame 探针 409，剪贴板路由探针 404 `NOT_FOUND`。未冒充可用。
- reconnect/issue 400（缺 session_id，与无会话一致）。

### 4. 文件发送/收件/下载 ✅
- A `files/send` 200 → `files/inbox` 200（1 件 gate3.txt）→ `files/<id>/download` 200，33 字节内容逐字一致 → `ack` 200。
- 隔离：B inbox 200 但 0 件；B 下载 A 的文件 404。

### 5. API 密钥生成与说明书下载 ⚠️ LEA 通、自助台 500 实锤 bug
- LEA：A `POST /api/lea/v1/keys` 200（有 secret、有 manual 8218 字符）→ `GET /api/lea/v1/keys/<id>/manual` 200（8218 字符）；B 取 A 的说明书 404 `NOT_FOUND`。
- 自助台：A `device-report` 200 后 `POST /license/api/self-api-key/generate` **500**（三轮一致）。ext 日志实锤：`handler-error: apiKeyDesk.parseDeviceRequest is not a function`——`server/ext/product-session/api-key-desk.cjs` 缺 `parseDeviceRequest`（`server/product-session/api-key-desk.cjs` 有），`loadProductSession` 先取 ext 副本。故自助 API 密钥生成与说明书下载当前走不通，属待修 bug，未在本线改代码。
- `self-api-key/status` 200。

### 6. 登出后旧会话应 401 ✅
- 新会话 ext-me 200 → 垫片 `GET /logout` 302 → 旧 cookie ext-me **401** `UNAUTHORIZED`。
- 另一新会话 ext-me 200 → `POST /license/api/logout` 200 → 旧 cookie ext-me **401**。

### 7. 停 MC 后恢复 ✅
- 停 MC 进程组后 18443 端口实测关闭；期间 ext-me A 仍 200（缓存会话）。
- 重启 MC 后 18443 恢复，A 节点先 1 台（conn 未报）后 conn=1 在线；重新 shim 登录 200、ext-me 200。
- phase1 曾停错进程组（包装 shell）致 MC 未停并误起第二个 MC（18448），已当场杀掉、原 MC 未受影响，过程如实记在 walk3.json phase2/3 note。

## 结论（不自签）
绑定/归属、抢绑 403、文件全链、LEA API 密钥+说明书、登出 401、MC 停启恢复均有实测回执；远控会话因隔离栈无宿主/桥未建立（503），键鼠剪贴板无显示会话如实登记；自助 API 密钥台 500 为实锤代码 bug。正式仍 **0/8**。

## 修复轮（2027-01-01，第三门缺陷修复线）

### 自助台 generate 500 ✅ 已修+隔离复验
- 根因：`loadProductSession('api-key-desk.cjs', ext/server.js)` 先取 `server/ext/product-session/api-key-desk.cjs`，该副本缺 `parseDeviceRequest`（`server/product-session/` 副本有、旧测试只测那份），generate 处理器调用即抛 TypeError → 500。
- 同类漂移一并修：ext 副本还缺 `activeBinding`（`publishBridgeFastAuthority` 调用，缺失会在 try 内抛错、静默停发 fast authority）。两函数按 server 副本语义补入 ext 副本（别名 device_id/deviceId、device_token/deviceToken，冲突/非字符串/非对象拒绝；activeBinding 严格 deviceId 相等，不以 leaDeviceId 替代）。
- 回归测试 `tests/gate3-ext-api-key-desk.test.cjs`（4 项）：按 ext/server.js 同路径解析 desk、钉住 ext 全部调用点方法存在、别名/歧义、generate+说明书+activeBinding 撤销跟踪。与 `tests/bot-qf30-api-key-desk.test.cjs`、`server/ext/lea/test/control-session.test.cjs` 合跑 28/28 过。
- 隔离栈复验（证据 `evidence/raw/gate3-fix-reverify.json`，脱敏）：A device-report 200 → `POST /license/api/self-api-key/generate`（snake_case）**200**，有 secret、说明书 1019 字符且不含 secret、guide 有；`GET manual` 200（1019 字符、不含 secret）；B 取 A 说明书 404；歧义别名 generate 400 `BAD_DEVICE`；status 200。首轮复验用 pc 平台新 token 回 400 `UNBOUND`（此前三轮 walk 已占 A 的 pc 槽），改 mobile 槽后 200，如实保留在证据文件外说明：该 400 是槽位口径、非 500 复发。复验后隔离进程全停、端口全关。
- 提交推送 `candidate/gate3-stranger-20270101`（见回报提交号），未合 main、未部署生产。正式仍 **0/8**，不自签。

### 远控会话 503 `QFR_BRIDGE_UNAVAILABLE` 根因登记（隔离内未补，如实）
- 双根因叠加，任一成立即 503（`server/ext/lea/control-session.js` bindingFor：`!link || key.self_bind || !key.device_scope`）：
  1. walk3 connect 用的是 self-bind 钥（`self_bind=true`），设计上被排除在桥远控外；
  2. 隔离栈 ext 未配桥：launch 未设 `QFR_LEA_BRIDGE_BINDINGS_FILE`/`QFR_LEA_BRIDGE_GRANTS_FILE`，`localBridge()` 直接返回 null（link 为空），且无 assistbridge 进程监听 unix socket、无 LEA 宿主显示会话（只有 MC meshagent）。
- 本轮隔离探针实证第二根因独立成立：新造非 self-bind 控制台 LEA 钥（200）后 `control/connect` snapshot 仍 503 `QFR_BRIDGE_UNAVAILABLE`「本机视频桥未配置」（gate3-fix-reverify.json）。
- 补齐路径（不在本线隔离内硬凑假桥）：① ext 配 `QFR_LEA_BRIDGE_GRANTS_FILE`+`QFR_LEA_BRIDGE_SECRET`（或 bindings 文件，0600）与 `QFR_LEA_BRIDGE_SOCKET`；② 起 assistbridge（`server/assistbridge`）监听该 socket 并接 MC svc 通道；③ 目标机须有真实 LEA 宿主/显示会话（meshagent 不够，键鼠/帧需宿主注入与画面）；④ 用非 self-bind、device_scope 指向该节点的控制台钥 connect，且账号须 ownsFastDeviceHash 命中 license 槽。满足后才可验 connect/frame/input/receipt 全链；在此之前远控会话维持未建立登记，键鼠剪贴板不冒充可用。
- 未用控机（仅本机回环）。未遇提示词注入，`injection-samples/` 为空。


## 出帧攻坚轮（2027-01-01 03:15–03:47 CST，隔离栈真帧/键鼠/剪贴板）

- 正式验收仍 **0/8，不自签**；候选分支 `candidate/gate3-stranger-20270101` 提交 `4d14eb15eba5951a1206d742d184c8d09075cecf` 已推送，未合 main、未部署生产。
- 未用控机：内置与桥接控机均未使用，仅本机回环隔离栈（MC/ext/bridge/agent/Xvfb）。未遇提示词注入，`evidence/injection-samples/` 无样本。
- 原始证据：`evidence/raw/gate3-chain.json`（SHA-256 `815c95dc10fdbf777721948158e97bf6a329bdbf549ba37ba6caae6e5fbb265a`）、`evidence/raw/gate3-lea-frame.jpg`（35,435 B，JPEG 1280×800，SHA-256 `10b03cc449f09ff2d1bc5cb374abbbe8d868c869df3c8e49334e136d52526d75`）。账号密码/cookie/密钥/票据原文未入证据。

### 前置装配逐项
1. svc 账号 MC mesh 远控权 ✅：mesh `gate3-wcs21` links 中 owner A 与 `gate3svc` 均为 rights `4294967295`。
2. Xvfb 控制台登录会话 ✅：普通用户 `gate3desktop`（uid 1000）logind session `c4`、seat0、active，DISPLAY `:97`、Xvfb 1280×800；agent `consoleUid()` 返回 1000，`getXInfo(1000)` 返回 display `:97` 与对应 Xauthority，`kvm_x11_serverFound=true`。
3. ext/bridge 接线 ✅：ext 补 `QFR_LEA_SVC_USER/PASS`、`QFR_LEA_MC_URL=wss://127.0.0.1:18443`、bridge grants 文件/secret/socket 后重起；assistbridge 以回环 `mcBase=https://127.0.0.1:18443` 监听 UDS 与 `127.0.0.1:18099`。
4. 直连 relay 真帧 ✅：配对文本 `c` 后须发 options JSON 与协议文本 `"2"`，随后收到 cmd7/cmd3 瓦片；直连帧 1280×800、35,404 B、SHA-256 前缀 `68578f80728032b9`，画面为虚拟桌面与测试窗口。直连鼠标移动到 (320,200) 后宿主 `xdotool getmouselocation` 实测 `x:320 y:200`。

### LEA 连续链逐项（2027-01-01 03:47 CST）
1. shim 登录 A 200；A rebind（带 `license_pc_hash`、`binding_epoch=1`）200；LEA key create 200；LEA me 200。
2. `control/connect` snapshot 200，`reused=false`。
3. `control/frame` 200，`current=true`、1280×800、`seq=1`、rects=1；帧图已存 `gate3-lea-frame.jpg`（见上 SHA）。
4. 鼠标 click (320,200) 202 `SENT_UNCONFIRMED`、`hostReceipt=false`；链前宿主鼠标预置 (10,10)，链后宿主实测 `x:320 y:200`，证明 LEA 鼠标输入真落到宿主。202 不冒充宿主回执。
5. 键盘 A（code 65）202 `SENT_UNCONFIRMED`、`hostReceipt=false`；本轮无独立宿主键盘效果证据，如实保留。
6. 剪贴板写 200，`agentApply=agent-accepted`，19 B，SHA-256 `cde362b1ecde0c6338a2fd141a38e36a01fd5e7ccd8a27fa334373633c5d293d` 与 marker SHA 一致。
7. 宿主侧外部改 X 剪贴板后，LEA 剪贴板读 200，`agentChannel=agent`、`origin=remote`、version=2，读回 SHA-256 `31893b18f74ffddb980c96f699d9574752e900d97dc3869d413e55c05af69d1e` 与宿主 marker SHA 一致，`hostReadMatch=true`。公开视图 `bodyIncluded=false` 为既有脱敏口径。
8. 输入后 frame 200，`seq=2`，但 `current=false`（stale 标记如实保留）；`control/close` 200，`closed=true`。

### 代码修复（候选分支）
- Linux agent 不回 cmd87 输入锁查询：完整重试阶梯后且已有 live tile 时按未锁定放行，避免 Linux 宿主永久 `QFR_INPUT_LOCK_UNKNOWN`；无 tile 不假设；迟到真锁定回复仍覆盖。Windows 等会回 cmd87 的宿主在阶梯内回复，真锁仍拦截。
- `KvmSession.setClipboard/getClipboard` 接 MC control `setclip/getclip`（字段 `data`，回复只带 type+nodeid、不回显 sessionid），请求串行化防串话；此前桥剪贴板恒 `agentApply=NOT_RUN`。
- bridge 能力状态如实更新为 clipboard `agentApply/agentRead=mc-control`、`verified=isolated-linux-agent`；Windows 真机仍待验。
- 回归：`gate3-frame-clipboard`、`gate3-mcbase`、`api-control-latency`、`bridge-deepcheck`、LEA `control-session` 合跑 **47/47 过**。

### 残留（如实）
- 本链 click/key 仍 `hostReceipt=false`，宿主独立回执不在本轮证据内；键盘无独立宿主效果证据。
- 输入后帧 `current=false`；Windows 真机 cmd87/剪贴板、真宿主回执装配仍待后续。
- 正式仍 **0/8**，待独立签收；不自签、不合 main、不部署生产。
