# K2 staging 接入清单与真实传输注入点（2026-12-12）

口径：本文件是接入施工单，**不是 K2 PASS**。两面已对齐合入
`ci/parent-k2-real-20261212`（基集成4）：`qa/k2-prep/` 契约面 +
`server/k2-wiring/` 服务端适配层。未部署生产，未改生产路由。
真实接通 = 下表注入点全部换真 + staging 端到端实测证据齐全。

## 注入点总表

| # | 能力 | 契约面（qa/k2-prep） | 服务端面（server/k2-wiring） | 真实注入物 | 现状 |
|---|---|---|---|---|---|
| 1 | 宿主会话 开/点/输入/提权/重连 | `HostSession({transport,endpoint})`，`transport.send({op,...})` | 无（服务端不控宿主） | 真实宿主传输（Win/Android/Web 各一）+ 真机/测试机 | 未接：只有合成 transport |
| 2 | 快照帧 | `SnapshotChannel({transport})`，帧 `{platform,seq,width,height,hash,capturedAt}` | 无 | 真实截屏通道；seq 单调、hash=帧 SHA-256 | 未接：Win44/Android45/浏览器槽实拍未跑 |
| 3 | 会员权益判定 | `authorizeBind/applyProExpiry`（3.0 口径 2+2、Pro UNLIMITED） | `createK2Wiring({licenseCore})` 复用真实 `evaluate/buildStatusView` | 唯一写者持有的 license-core 实例（同进程） | **口径分歧未裁**：core `SLOT_CAPS={pc:2,mobile:1}`（2.4.4）vs 契约面 mobile:2；`alignment.test.mjs` 已 pin，换真前须裁决改哪边 |
| 4 | AI 通道 | `AiAdapter({enabled,validateKey,call,fallback})` | `aiChannel` 显式注入（可 null=纯知识库），真实 `ai-channel.js` | staging AI 配置+钥（注入 readKey，不读生产钥文件） | 未接真实模型；降级语义两面已对齐（降级≠AI 成功） |
| 5 | 审核闭环 | `ModerationLoop` 幂等提交→裁决→记录 | 无（客服 ticket 不是审核闭环，不混报） | 真实审核账号+隔离数据存储 | 未接 |
| 6 | OPS-09 API 凭证即权限 | `Ops09Authorizer({credentials,now})` 逐请求授权+审计 | `authorize/openSession/reply` 逐请求重裁、无缓存（已对齐验证） | 真实凭证存储+审计落盘；`resolvePrincipal` 接真实认证层 | 裁决登记待执行方自裁决；认证层未接 |
| 7 | 环境守卫 | `assertIsolated(endpoint)` 拒生产域名/非隔离端点 | 无 listener、无生产路径（构造即隔离） | staging 域名须先登记进守卫白名单口径（.test/.local/localhost 之外一律拒） | staging 环境与测试账号仍缺 |

## staging 接入清单（按序，齐备才谈 PASS）

1. 环境：staging 后端（非生产域名、独立账本目录、独立 support store 目录）、
   测试账号（普通/Pro/过期 Pro/封禁各一）、测试设备码（pc/mobile 各≥3 台份）。
2. 权益口径裁决：mobile 槽 1 还是 2，改 core 或改契约面二选一，
   同步更新 `alignment.test.mjs` pin 与会员文案；Pro UNLIMITED 与过期超额
   暂停（最早合法取得保留）在 core 内落地或明确不做。
3. 平台映射层：入口把 windows→pc、android/ios→mobile（iPad 归 mobile 池）
   后再调服务端面；原始平台名直传会被 BAD_REQUEST 拒（已 pin）。
4. 认证层：`resolvePrincipal(context)` 接真实会话/Cookie/CSRF/速率限制；
   请求 body 永不作身份（服务端面已拒伪造，已测）。
5. 宿主传输：三端各接真实 transport，跑开会话/点击/输入/提权/断开/
   重启重连（有界退避）+ 快照帧（seq 单调、陈旧帧拒绝）端到端留证。
6. AI：staging 通道开关/钥有效性/主备失败降级实测；`source=ai` 只认
   全 ai 消息，降级报 support（已 pin）。
7. 审核：真实账号提交→审核→生效/驳回→记录闭环，幂等去重实测。
8. OPS-09：裁决登记后接真实凭证存储与审计落盘；撤销/过期/缺 scope
   逐请求拒绝实测；多 worker 时会话锁/粘性路由与 AI 队列统一
   （服务端面 active 集仅单实例有效，README 已声明）。
9. TDZ/加载序：本面模块任意序加载已测；webapp `lint-no-cycles.mjs`
   需 acorn 依赖，沙箱未装未跑，staging/CI 装依赖后补跑登记。
10. 验收证据：每项留 staging 实测记录（请求/响应/截图/日志），
    合成夹具与本地契约测试不算 PASS（口径不变）。

## 红线

- 不部署生产、不改生产路由、不读生产钥/账本；守卫拒绝生产端点。
- 权益判定只认 license-core 唯一写者，不另开账本实例、不从文案猜权限。
- 降级/知识库回复不报 AI 成功；客服 ticket 不报审核闭环。
