# QFRemote 只读来源验真接口（独立候选，未装配）

本组件补先前 QFR 同源网关源码包的信任入口，不是独立账号或设备服务，不发登录、证书或令牌。它把服务器管理方提供的、分别钉扎签名和独立提交证明检查成原现有端口；没有获准来源时没有成功路径。没有动冻结代码、线上、协议/密码、用户记录、旧站或 QFCore 键鼠。

## 冻结版原件结论：不足以供正向授权

QFR 冻结提交 `52633454c9e09fa5141311cab86468a7274a172e`：

| 原件 | 原行为 | 不能当成什么 |
| --- | --- | --- |
| [server/register/server.js:199–221](https://github.com/a718983610-sys/qfremote-app/blob/52633454c9e09fa5141311cab86468a7274a172e/server/register/server.js#L199-L221) | 站方注册服务做风控/许可，然后走 Mesh adduser。 | 没有脱离 Mesh 的稳定账号标识发行端。 |
| [server/loginshim/server.js:4–16](https://github.com/a718983610-sys/qfremote-app/blob/52633454c9e09fa5141311cab86468a7274a172e/server/loginshim/server.js#L4-L16)、[server/ext/server.js:1042–1114](https://github.com/a718983610-sys/qfremote-app/blob/52633454c9e09fa5141311cab86468a7274a172e/server/ext/server.js#L1042-L1114) | 旧 xid 保鲜；本站 `sha256(cookie)` 查 `{user,siteadmin,exp}`，统一 resolver 还回退旧控制台。 | 真实本站会话存在/已退出可以核对，但不证明当前稳定 ID、登录代次和同基线来源。 |
| [server/ext/server.js:579–596](https://github.com/a718983610-sys/qfremote-app/blob/52633454c9e09fa5141311cab86468a7274a172e/server/ext/server.js#L579-L596) | 账号台账以当前用户名作键，补写原名/标记/历史。 | 改名记录、旧用户名和管理角色均不是不可复用身份。 |
| [server/friends/server.js:628–659](https://github.com/a718983610-sys/qfremote-app/blob/52633454c9e09fa5141311cab86468a7274a172e/server/friends/server.js#L628-L659)、[server/ext/server.js:499–524](https://github.com/a718983610-sys/qfremote-app/blob/52633454c9e09fa5141311cab86468a7274a172e/server/ext/server.js#L499-L524) | 好友会话依用户名/旧 bind；撤销 xid 只撤销该旧会话缓存和已知哈希。 | 不提供 QFCore 当前登录代次或全链撤权水位。 |
| [server/ext/lea/lea-routes.js:1459–1488](https://github.com/a718983610-sys/qfremote-app/blob/52633454c9e09fa5141311cab86468a7274a172e/server/ext/lea/lea-routes.js#L1459-L1488)、[server/ext/lea/lea-core.js:2451–2506](https://github.com/a718983610-sys/qfremote-app/blob/52633454c9e09fa5141311cab86468a7274a172e/server/ext/lea/lea-core.js#L2451-L2506) | LEA 真实绑定代次由用户名和 Mesh 节点可见性形成；`muse.execute` grant、Key 吊销均属于 LEA。 | 不能把 LEA 数填 QFCore 设备 ACL、共享身份或实时撤权。 |
| [server/ext/license-core.js:316–320](https://github.com/a718983610-sys/qfremote-app/blob/52633454c9e09fa5141311cab86468a7274a172e/server/ext/license-core.js#L316-L320)、[server/ext/server.js:3140–3150](https://github.com/a718983610-sys/qfremote-app/blob/52633454c9e09fa5141311cab86468a7274a172e/server/ext/server.js#L3140-L3150) | 真实付费资格、试用、Pro 名额和封禁制度；浏览器 `/license/api/me` 走可写 evaluate。 | 名额/设备码/许可账号不等于被控宿主归属；GET 不是只读权威快照。 |

真正可用于此处的现成代码是 `license-core.js` 的 `activeBansFor/activeKeys/effectiveExpiry/proState`（源码 SHA-256 `fa94352c04207e7b806812460bb62bec1b8a2378708f57ed9119db00debf0322`），只能当资格计算器。通道和真实版本必须另经批准的许可账本发布者证明，且稳定账号到权益台账主体的映射只能从验签原件取得。

### 3.0 候选的源码复核

原始版本 `aeb4303c3ed9c89cb5830b6fcfddf4834cc9bb75` 的整文件摘要见上。当前候选整文件 SHA-256 为 `d4dbd22f0e86b0a9bfd73abeae2664ec086d186b657ca8989001aa169ed239fc`。逐段复核的变化包括注册来源归一化和注销清理、停止新售永久套餐、设备槽位归属查询，以及本次只接受电脑槽位的只读查询。测试从原始版本独立提取上面四个资格函数和 `accountSlotHashes`、`activeDeviceBan` 的函数体指纹。六段字节均未改变。整文件与这六段均须通过，更新候选指纹不代表部署端或签名权威已经验收。

## 上游适配要求和读取顺序

- 配置为受信宿主手工装配：`createSignedAuthorityPorts(config)` 输出当前网关需要的 `clock/resolveVerifiedLogin/readBindingPage/readCheckpoint/readVerifiedGrant`，未获得批准的真实 Rust `fetchSelected` 时不要装配产品目录或 HTTP 正向结果。这个构造器不能通过客户请求访问且无自动实例化。
- `keyByRole.login/acl/head` 是管理方另线核验且三者不同的 Ed25519 公钥。配置人物角色明确：稳定账号与映射由 **同一已核登录发行者**给出；ACL 与撤权状态由 **同一已核设备授权发行者**给出；协调者证明当前已经应用的撤权及版本。不会把这两组内部字段写成我们实际没验证的其他签名者。许可发布者需独立并接真实版本化只读条件。
- `storage.loginDir/aclDir` 是两个固定受保护的绝对目录。登录文件名为精确已验证本站会话摘要 + .json；ACL 文件名为 SHA-256(规范 JSON `{scope,selector,session_hash}`) + .json。普通文件受限读取、拒绝符号链接，前后同一文件元数据；文件配合上游原子替换和摘要签名。账号、设备等业务名或用户名从不拼接磁盘路径。32 位设备分页是单次查询规模，不截断总名额。
- 两类原件和 live head 均使用 `{payload,signature}` 规范 JSON 封装，Base64URL 无填充；payload 为键排序、无空格、无双键的 UTF-8 JSON。签名消息为 ASCII 域分隔 `qfr.product-authority/1\n<deployment>\n<role>\n` + payload 原字节。三种 schema 各自为 `qfr.product-authority.{login|acl|head}.v1`。源码是字段、类型、版本和限值的最终清单。
- `readCommittedCheckpoint({session_hash,scope,selector},now)` 必须是与候选文件和 head 回调**独立实际存储来源**的验证读，返回当前提交 `{commit_serial,login_sha256,access_sha256}`。单调序号与原件摘要一并承诺，在同一原生登录的真实发布系中不得重用同一序号发相异内容；该提交源应跨进程/重启保持最新。不是把待审核 JSON 或一次签名回包再读一遍。当前冻结树没有这样的独立发布端或已批准快照。
- `askCurrentHead({session_hash,scope,selector,challenge})` 由单独钉住的协调者按该次随机挑战签当前提交、登录代次、绑定/资格版本与撤权水位；重放相同旧签名不通过。每次读取个别页面或设备前后和给出资格投影后重新取证，提交序号和两份摘要均须与独立提交源吻合。窗口 20 秒，快照到期、来源不可读、混源、跨设备、同序号内容改变均不回退。这是有界同步可信端口，不是允许在现有 Web 执行线程做同步网络等待；准入服务的合约和耗时达标需另验。
- `license` 只接受生产当前唯一账本持有者的裁剪只读方法与对应已独立证实的 `readMetadata(stableAccountId)`。不要从待审 ACL 自填许可修订；不另开写者、不新增通用查询，不以会员授予宿主控制。

## 仍缺、未做

真实稳定登录及映射上的原件和发行权归身份维护方；设备唯一身份/所有权/共享 ACL、撤权代次值与落地回执归设备权威；独立协调者、持久提交证明与许可账本版本来源未交；可信 TLS 代理和 Rust 端接线仍独立。已做的是验证消费侧，不能颠倒成这些上游已建、真实用户已获授权或正式撤权/首帧已验。内存夹具的真实签名、实际本地文件和冻结许可计算不替代生产权限项。未启用真实接口、发证、加旧兼容授权或启动主机。

### 冻结原件复核（只用于源码来源，不是正式签发）

冻结文件已从 52633454 的完整构建输入的源归档取回，Git blob
580808b5d1badb876ce92e31fa1dfaa87f9b53bf 与上文独立 SHA-256 一致。
使用 tools/qfr-cohort/compare-frozen-license-source.py 传入已授权的本地原件及
完整本地提交号，可复核原件指纹、比较当前源码及四个只读方法的函数体。
当前源码的差异集中在注册地址归一和过滤、登记索引及受信注销清理；
方法体逐字一致不代表完整文件一致，也不使当前工作树成为已批准的生产账本。
冻结摘要检查未改，仍要求独立复核。真实登录、账号映射、设备授权和版本化
账本发布证据仍必须由各自的权威提供。
