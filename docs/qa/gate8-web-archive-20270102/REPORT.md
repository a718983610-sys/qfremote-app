# 八门 Web 发布档案 + 东京包实体见证（2027-01-02）

正式 3/8（一、二、七），八门 HOLD，不自称正式通过。未合 main、未切生产、
未删 MC，未碰用户电脑前台。Apple 排除（3.0.1）。未遇提示词注入。

## 结论

**Web 发布档案实体已组、包摘要已登记、东京隔离以包实体同次见证全链通**
（登录铸 qfr_ext、directory 200 1 在线、远控真帧 QFV1 seq1→3 864×540、
登出旧 cookie 401/401，ss 采样零 8443）。此前 gate8-web-distribution
「无包实体、无摘要、包实体见证未证」三项在本件关闭；2.4.4 共存/回滚、
Pro 视频实拍、生产装配仍未证（见末尾）。

## 档案身份

| 项 | 值 |
|---|---|
| 包 | qfremote-web-archive-20270102.tar.gz，5,850,586 B |
| 包 SHA-256 | 15d2789abc2a80daaf06639f7257a12f78b4463a243cc40b04839c562d0abc77 |
| 源头 | 9d8b154a3c55f3b50cf42a5c020847ddcc7d30d3（candidate/gate8-web-archive-20270102） |
| 基线 | 8727711c（candidate/gate6-web-wiring-20270102 定版头）+ 1 提交（见下） |
| 件数 | 656 件，11,639,912 B（逐件 SHA-256 见 package/WEB-ARCHIVE-MANIFEST.json） |

装配清单（逐件理由在 manifest 每件 reason 字段）：

| 树 | 件 | 纳入理由 |
|---|---|---|
| server/webapp | 212 | Web 控制台 SPA 静态树，前置代理直供 |
| server/ext | 244 | ext 服务：me 铸会话、LEA 路由、web 网关挂载、openReadonly 帧源 |
| server/product-session | 86 | web/native authority 装配 + qfcore 网关（directory/session/view） |
| server/loginshim | 7 | 垫片登录发 xid/xid.sig；ext 亦 require 其 appeal/reset store |
| server/register | 9 | 注册服务（见证账号由此创建）；ext require 其 state 模块 |
| server/assistbridge | 88 | 桥：LEA control 会话 + openReadonly 帧供给 |
| server/nginx | 8 | 前置代理契约/配置（PROXY-CONTRACTS.md，见证代理照此实现） |
| server/registration-ip.cjs | 1 | register require ../registration-ip.cjs |
| qfremote-web/SOURCE-HEAD.txt | 1 | 档案身份/源头登记（包内） |

外部运行时（不在包内，如实登记）：Node ≥22（node:sqlite；见证用东京
/opt/node-v24.22.1）；MeshCentral 不在包内（见证用东京 /opt/meshcentral
v1.3.1 隔离 datapath+隔离端口实例，meshagent 由该隔离 MC 下发，
agentbuilds 二进制目录自生产 datapath 只读拷入隔离区——netns 无外网
下不了 agent 文件；未碰生产库/配置）。

## 与定版头 8727711c 的一处偏差（登记）

872 头 assistbridge 把 MC 地址写死 127.0.0.1:8443（mc-session.js BASE，
config 无 mcBase），包实体在非 8443 的隔离 MC 上帧链必断
（实测 control/connect 502 kvm-connect-failed、view 503；其余链全通）。
gate3 分支早有 mcBase 回环配置（gate6 见证即借 gate3 桥），未进 872。
本线把该配置移植为 9d8b154a（config.js+bridge.js，+30/−2）：只认
https 回环、非法回落默认 https://127.0.0.1:8443，生产默认行为逐字不变。
档案以 9d8b154a 组包，SOURCE-HEAD/manifest 均登记基线与此提交。
register/loginshim 内网台账调用写死 ext 8448，故隔离栈在网络命名空间
（netns）内运行、ext 在 ns 内绑 8448，与生产 ext 物理隔离、无路由。

## 东京隔离见证（包实体解包同次，2027-01-02 09:56 UTC）

隔离形态：东京机 sudo unshare -n 网络命名空间（仅 lo），全栈回环高位口
（MC 29443/agent 29444/register 29445/native 29446/shim 29450/前置代理
29460/桥 TCP 29099，ext 8448 仅 ns 内）；解包后逐件 manifest 校验
656/656（evidence/01-manifest-verify.log）。桌面为 Xvfb :97 1280×800 +
xterm 窗口的隔离桌面，**不是真机，不冒充**。账号/密钥/token 全在东京
隔离目录 0600 生成，未取回；证据为脱敏计数（evidence/results.json）。

| 步 | 结果 |
|---|---|
| webapp index（包内静态经前置代理） | 200，6,994 B |
| 注册（经代理 /api/register） | 200 ok |
| 纯垫片登录 /qf-login | 200，cookie 仅 xid/xid.sig |
| directory（纯垫片 cookie） | 401 UNAUTHENTICATED |
| ext me（SPA 启动调用） | 200，Set-Cookie qfr_ext（铸造） |
| createmesh/agent 下载/msh | 200 / 200（3,757,520 B）/ 200（MeshServer 指向 29444） |
| Xvfb 隔离桌面 + agent 上线 | nodes 1、online 1（conn=1） |
| rebind（+license_pc_hash）/device-report | 200 epoch 1 / 200 |
| 内网发付费 d7 钥（隔离） | 200，webEnabled true（试用不开通 web） |
| LEA 钥/me | 200 / 200 |
| control/connect + frame | 200 snapshot；frame 200 current、1280×800、seq 2 |
| stats / directory | 200，deviceCount 1、onlineCount 1 / 200，devices 1、online true |
| session 预检 | 503 QFCORE_SESSION_UNAVAILABLE（契约内只读预检，如实登记） |
| view snapshot 流 | 200，QFV1 3 条，seq 1→3，864×540，6,303,277 B |
| 登出后旧 cookie me / directory | 401 / 401（退出语义不降） |
| 零 8443 | ss 采样 16 轮 :8443 命中 0（evidence/ss-samples.log、08-zero8443.log）；strace attach 无输出（ptrace 受限，原件为空如实留），netns 无生产路由为等效隔离 |
| 收尾 | 隔离进程全停，隔离端口全关（09-residue.log） |

过程如实登记：正式见证前有数轮中止跑（Node 20 缺 node:sqlite 改用
Node 24；许可台账缺失须显式种空台账；register 写死 8448 在未进 netns
的两轮中止跑中曾以隔离密钥打到生产 ext 回环内网口、被拒
REGISTER_LEDGER_UNAVAILABLE，未改生产任何数据，此后全程 netns；
agentbuilds 预置；MC 证书生成就绪等待）。最终见证为全新隔离目录单次跑通。

## 入仓

candidate/gate8-web-archive-20270102（基 8727711c）：mcBase 提交
9d8b154a + 本报告/manifest/SOURCE-HEAD/包摘要/见证证据原件
（docs/qa/gate8-web-archive-20270102/）。包实体 tar.gz 本地留存
~/workspace/qfremote/gate8-web-archive-20270102/package/，摘要登记入仓，
二进制不入 git（同 gate8-repack 口径）。

## 还剩未证

1. 2.4.4 Web 共存/回滚隔离原件：未证。
2. Pro 视频通道隔离实拍：未证（本件 snapshot 通道）。
3. 生产装配（web authority 配置/ingress/nginx 上线）：未部署，未证。
4. mcBase 提交未合 main，生产桥仍写死 8443（同机部署现行行为不变）。
