# 第一门补齐 C：普通新账号同版真实服务链（2026-12-31）

正式仍 **0/8**，不自签。锁定树 `candidate/gate1-locked-20261231` @ `59548a070a24a3e6ec091bb7f98f59dc9a9551ce`（工作树干净）。未碰生产数据、未切现网、未用控机（内置/桥均未用）。无注入样本。

## 隔离部署（本地回环，真实服务链，非 mock）

- MeshCentral 1.3.1（与生产同版，npm 包）全新数据目录，HTTPS 127.0.0.1:18443 / agent 18444；服务账号 gate1svc（隔离管理员）预置。
- 锁定树 ext 服务 127.0.0.1:8448（注册/垫片内网许可口写死 8448，故本地隔离才能同版真跑；东京候选端口会撞生产 ext）。隔离数据目录：许可、LEA、ext、权限台账（显式供给 `{}`，缺失时 LEA me 500 `permission-store-missing`，已实证）。
- 锁定树注册服务 127.0.0.1:18445（自签 TLS）、登录垫片 127.0.0.1:18450 → MC2。
- 原生登录/目录：ext 的 http 监听无法满足原生网关 `socket.encrypted` 要求，实测目录 403 `NATIVE_ACCESS_DENIED`（见仍缺 1）。故另以锁定树 `product-session/standalone.cjs` + 原生发行/权威装配在 TLS 127.0.0.1:18446 真部署（`native-https-harness.cjs`，仅做部署注入：MC 账号库验密、许可台账 evaluate、LEA 绑定台账，与 ext 同口径；Host 头按入站 TLS 终结形态供给 origin 主机名）。权威/回放存储与 ext 首轮共用同一隔离目录续开（bootstrap=false）。
- 真设备：A 自建设备组，MC2 下载 Linux x86-64 agent（id=6）+ .msh，本机真上线（node `htch-runtime`，conn=1）；服务账号由 A 加入设备组后 LEA 通道才看得到节点（未加入时 A 换绑 404「设备不存在」，已实证，属部署供给项）。
- 注册来源：隔离回环无 CF 边缘，请求带 `CF-Connecting-IP` 模拟边缘注入（两账号不同公网 IP + 不同设备 cookie）；其余注册/建号/许可登记均为真链。

## 逐项结果（原始回执 raw/，脱敏，密钥扫描干净）

| 项 | 结果 |
|---|---|
| 普通新账号注册 A/B | 真注册成功 200（MC 建号 + 许可试用登记）；同设备/IP 重注册被 L6 台账拒 |
| 垫片登录 A/B | 200，xid/xid.sig/qfrem 下发，控制台真返回；错密 cookie 调 ext `/license/api/me` 401 |
| ext 账号核验 | A/B `/license/api/me` 各回本人 username |
| 原生登录 A/B | 200，Ed25519 票据，account_id 互异，login_generation 递增；错密 401 `NATIVE_LOGIN_REJECTED` |
| 设备归属 | A 节点可见、B 节点清单空；B 换绑 A 设备 403（绑前绑后均拒）；A 换绑 200 binding_epoch=1；A 登录证明 200；B 自助绑定签发 403 `QFR_LEA_NOT_BOUND` |
| 自助绑定发钥 | A issue 200 → 设备 P-256 签名 complete 200 发钥（仅记哈希）；票据复用 401 `QFR_TICKET_REUSED`；A 钥清单 1、B 0；LEA me 带钥+防重放头 200 回本人账号 |
| 原生目录 | A directory 200 设备 1 台（qfd_219d…，binding_revision=1）；B directory 200 设备 0 台；identify 均 200 |
| 换号隔离 | B 看不到 A 设备/钥，抢绑全拒；B me 回本人。**缺口：A 经垫片登出后旧 xid cookie 调 ext me 仍 200 回 A**（MC cookie-session 无状态，正常登出不吊销 ext 侧 xid；见仍缺 2） |
| 断网/停服恢复 | MC 停：垫片登录 502 不假报、无 xid；ext me B 靠验真缓存仍 200（见仍缺 3）。MC 重启：agent 自动重连 conn=1，A 重登 200，钥/设备清单仍 1/1，原生重登目录仍同一设备。原生服务停：目录连接拒绝；重启后旧票 401 `NATIVE_AUTH_REQUIRED`，重登目录恢复 1 台同 id |
| 重连票据 | issue 200 → resume 200（binding/grant epoch=1）→ 复用 401 `QFR_TICKET_REUSED` |

## 仍缺 / 缺陷（签认前）

1. **ext 原生目录不可达**：ext 为 http 监听，原生网关要求 TLS socket，目录恒 403。本轮靠独立 TLS 装配真跑通；生产装配须把原生网关放到 TLS 终结进程（或 ext 改 TLS），未定版未部署。
2. **登出不吊销旧会话**：正常登出后旧 xid 仍可调 ext 接口（换号隔离判据「旧凭据不能再用」未满足）。ext 有 revokedXids 机制但正常登出路径未接。
3. ext 验真缓存使 MC 停机期间 me 仍回成功（缓存窗口内不假报边界须定版说明/缩短）。
4. 原生目录设备 `online:false`、`platform:"windows"` 为装配默认值（真 agent 在线、Linux），在线状态/平台未接真实来源。
5. 同版 APK 清装实走（补齐 A/B 项）不在本轮；本轮客户端为协议级真请求，非同版包 UI。
6. 独立复核者按本报告重跑签认；正式仍 0/8。

## 清理

隔离进程（MC2/ext/注册/垫片/原生 TLS/agent）已停，/opt/meshcentral 本地软链已移除，MC 包目录已删；隔离数据在 /tmp/gate1c-stack（账号密码仅在该目录 0600 文件，未进证据）。
