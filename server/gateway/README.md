# 外部 AI 智能助手网关 · P29 隔离原型

仅可运行于本地合成设备。没有真实 Bridge 连接器、宿主点击/键盘注入、OS 提权、真实重启、站长管理接口或任何生产集成。

要求 Node.js ≥22（本轮 v24.22.3）；零第三方依赖，不必 npm install。

```sh
# 在解包根目录运行；每次指定新的输出目录，保留旧日志。
P29_OUT=evidence/my-new-run node tests/run.mjs
# 或 npm test（默认 evidence/final，已存在则拒绝覆盖）

# 启动交互演示；0 由系统分配空闲端口，永远只绑定127.0.0.1。
node src/cli.mjs demo 0
```

演示输出仅本次合成设备的临时 bearer、URL 和私有临时数据目录。不要把演示 bearer 用于实际服务或提交到仓库。Ctrl+C/SIGTERM 停止并释放会话；数据目录留存于本次 OS 临时目录供检查，不连接任何外部地址。测试使用同样临时布局，结束仅清理自身创建的夹具目录，日志已复制到指定证据目录。

## REST 用法

所有控制调用都须 `Authorization: Bearer <演示凭证>`；JSON body。下面 `BASE`、`TOKEN`、`SID` 由演示输出与连接响应取得。

```sh
curl -X POST "$BASE/v1/sessions" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' --data '{"deviceId":"synthetic-device"}'
curl -X POST "$BASE/v1/sessions/$SID/actions" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' --data '{"requestId":"example-1","action":"click","arguments":{"x":10,"y":20}}'
curl -X POST "$BASE/v1/sessions/$SID/reconnect" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' --data '{}'
```

- `POST /v1/sessions`：仅 deviceId，凭证合法且绑定、未受限制才建立会话。
- `GET /v1/sessions/:id`：读取绑定会话当前四层状态。
- `POST /v1/sessions/:id/reconnect {}`：同一权威复核、有界重建，不重放旧动作。
- `DELETE /v1/sessions/:id`：只关闭自己的控制会话。
- `POST /v1/sessions/:id/actions`：requestId、action、arguments；action 只允许 click(x,y)、input(text)、elevate({})、reboot({})。
- `GET /health`：仅报告隔离原型模式，不等于生产健康或真实设备可用。

每次动作重新检查凭证状态是撤权/安全一致性核验，不是人工确认或第二授权来源。参数中不能自报 subject、isAdmin、权限、目标 URL 或命令。凭证和审计管理只有受信离线主机函数，没有网关管理路由。相同主体/设备/requestId 不重复派发；不同载荷返回 REQUEST_ID_CONFLICT。UNKNOWN_OUTCOME 不等于成功，不能用新ID自动重试该旧动作。

## MCP 子集

`POST /mcp` 接收 JSON-RPC 2.0 单条 JSON，支持 initialize、notifications/initialized、tools/list、tools/call。协议版本声明2025-03-26；8个工具 computer_connect/status/reconnect/close/click/input/elevate/reboot。tools/call 与 REST 共用凭证与网关，工具参数见 tools/list。初始化/工具描述不建立控制会话，可无凭证读取；每个控制调用都须 bearer。

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"computer_connect","arguments":{"deviceId":"synthetic-device"}}}
```

这是 MCP JSON-RPC/tools 研究子集，没有SDK认证、SSE/会话恢复/协商全规范或生产OAuth；不声称对所有MCP客户端兼容。

## 存储与边界

gateway私有目录0700，credentials/requests/audit文件0600。审计为HMAC链＋独立head，先记派发意图再派发、后记结果；键只保存在网关主机，不发给控制客户端，输入正文与 bearer 不入审计。丢失、坏JSON、链破坏、截尾、检查点不符均拒绝后续派发。崩溃窗口可能造成审计不一致并停用，需获授权人工核对，不自动补写“成功”。

审计并非硬件WORM：网关主机root/可同时改写日志、密钥、head或整体旧备份的攻击者不在本原型防护能力内。生产必须将审计与被控主机隔离，并加入独立服务/外锚。不能把接口不可删改、HMAC篡改可检测扩大为任何主机管理员都不可篡改。

连接预算250ms、动作预算250ms是可调的隔离测试默认值，不是产品承诺。四层默认值120秒空闲/30分钟会话/24小时快速待命仅作用于本内存合成连接，不修改生产超时参数。连接失败有有界退避/取消；动作已派发后断线、超时一律UNKNOWN，不自动重放。模拟 reboot 只改变内存设备的在线时间，不能让宿主重启。模拟 elevate 只置合成布尔值，不能让宿主获得权限。

正式权益authorize四态/版本同步、真实设备适配、凭证发行权威、分布式并发持久化、TLS/OAuth/限流和审计外部锚点均待后续合同与集成。合入、冻结RC、生产、live、发版均未授权。详见 REPORT.md、docs/DESIGN.md、docs/QUESTIONS-AND-INTEGRATION-GATES.md。
