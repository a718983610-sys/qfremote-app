# QFRemote 原生只读授权网关 · 本地源码候选

这是实际可运行的 HTTPS 服务端适配器，已接 SQLite 软件通道权限读取端，不是客户端界面包。已实现原生身份确认、授权设备目录、指定设备修订再验。**较后的 Software 专用只读 worker 只在独立可信配置下可接通，本包的基础/默认状态仍无原生媒体。不是正式发布。** 网页端、旧登录、生产服务不改、不启用跨 App 自动恢复、键鼠、文件、外部 AI 或 Mesh 回退。

## 接线位置与关闭状态

- 在 QFR 冻结版本 52633454c9e09fa5141311cab86468a7274a172e 上，先叠已有网关/签名读取/本地 SQLite 发行及浏览器只读网关差量（上一份 LocalAuthority-NativeView-Replay 的 QFR 原链），再核 BASE.sha256、应用原生授权差量。不配置媒体时无需修改 QFCore 或端侧 UI。若另叠 Software 专用只读媒体源包，请参见 NATIVE-SOFTWARE-VIEW.zh-Hans.md。临时目录逐件重放，不碰发布分支。
- 新路由只认直接 TLS 下的 **POST /license/api/qfcore/native/v1**；不接受 HTTP、Origin/Fetch/CORS、Cookie、转发头、浏览器连续性证明、URL 带查询或其它路径。维护源仅启用同一固定地址，正式配置钉定 https://app.qfremote.top；隔离配置只收 127.0.0.1 真 TLS。端侧必须正常校验证书、禁重定向、取消实际请求。
- 受保护的构造端点 createExtServer(productConfig, nativeConfig) 第二个参数显式装配，入口默认不传，不从环境、请求字段、URL、自报身份或旧网页登录导入。服务切实直连 TLS 的配置需要另行接入；不要把 HTTP 下的 X-Forwarded-Proto 当验证通过。
- nativeConfig 必须有各自可信且来源相互隔离的公钥/身份、readNativeSession、software verifierConfig、本机共享持久的 replay、及真实 QFCore fetchSelected。正式身份发行方 Ed25519 公钥不可复用本地授权端任何签名公钥。测试不设正式 signer、不发正式凭据。没有正规原生登录来源时不开放。
- readNativeSession(session_hash) 独立于权限快照、从原生现有的已验证登录/单用途凭据登记取 exact match：token_id、subject、audience、application、channel、expires_at_ms、proof_key_sha256、account_id、login_id、login_generation。subject 仅为本机台账互查，既不从请求读也不发送；不可变主体与当前软件会话必须已由批准的正常登录认证。退出、停止、换号、撤销即标成无效；不给无法核实的原生用户发票。
- 在受保护的空 0700 目录一次性初始化 openNativeReplayGuard(root, pins, {bootstrap:true})，以后只打开已配对的本机库。它只存摘要和到期秒，跨重启拒绝重放；正常使用多个进程须共享同一数据库和同一原生角色，禁止各实例独立创建一个井。横向多主机共享与防整盘回滚尚未验证。
- fetchSelected 只能接真实 QFCore 独立、当前、精确设备注册来源，受限只读。每页最多 32，输出只取经权限交集的设备；调用前/返回后/发包前再次核实当前身份、绑定、权限、撤权修订和页次。接收取消信号、限时；没有经批准的 Rust 实体来源时不要安装空成功或假在线路由。测试注册目录来源使用合成卡片，这不替代生产设备注册/宿主联调。

## 端侧共同合同

1. **请求**：单个固定 HTTPS 路径，JSON 规范 UTF-8，键按字节序、无额外空格与重复键。动作仅 identify、logout、directory（可加 after）、revalidate/view（各必带 deviceId）。logout 与 identify 同形（仅 action 字段）：凭当前票据+设备证明吊销该票据/该会话本身，成功回包另带 revoked:true，旧票据随即被拒；不接受用户名等自报字段，不能凭用户名踢人，同账号其他会话不受影响。未装配 revokeNativeSession 时 logout 回 503，不假报已吊销。例如 {"action":"directory"}、{"action":"revalidate","deviceId":"example-id"}；不能加自报账号、能力、地址、原回执或任意输入。
2. **身份**：Authorization 为 QFRNative1 加空格、再是 base64url(payload).base64url(signature)，以 Ed25519 独立来源公钥验证。payload 使用同一规范 JSON；签名消息为 ASCII qfr.native-session/1 加 LF，再接 payload 原字节。schema=qfr.native-session.v1，audience=qfr.product-native.readonly.v1，channel=software，purpose=readonly，application 仅 windows/android/ios/ipados；另有 issuer、deployment、origin、token_id、session_hash、account_id、login_id、login_generation、issued_at_unix、expires_at_unix、proof_key。后者为当前 App 私有 P‑256 公钥的 DER SPKI Base64URL（无填充），并与现有独立原生登录记录钉住的 SHA 匹配。票最长 90 秒、不用于网页或其它 API；登出/撤权与 ACL 实时再核。本适配器不签发、不交换登录票。
3. **单请求绑定**：X-QFR-Native-Proof = v1.随机32字节小写十六进制.当前Unix秒.ECDSA签名；签名为 P‑256/SHA‑256 的 r||s 64 字节 Base64URL，不带填充。签名前按顺序以 LF 拼接 qfr.native-request/1、固定 origin、固定路径、POST、完整 compact ticket（不含 QFRNative1 前缀）的 SHA‑256 小写 hex、原始请求 JSON 字节的 SHA‑256 小写 hex、nonce、Unix秒，最后加 LF。窗口至多 5 秒且不能早于签发。没有 App 私钥、票复用但无新签名、或原网页连续性标记均不能使用。
4. **回包**：成功 schema=qfr.product-native.v1、audience、channel、request_nonce、login(account_id,login_id,login_generation,expires_at_ms)、view_available，后者在没有专用 worker 装配时为 false。目录 devices 行名称/平台/在线/忙碌来自可信设备投影；id、binding_revision、access_revision（mapping.license.revocation.directory 四修订串）及 valid_until_unix 来自当前快照，nextAfter 是同页游标。revalidate 用单设备作用域返回 device 对象不含假在线信息。读取身份状态不等于授予设备或延长既有会话。view 在真实核对选定设备后，若没有经批准的 Software-only worker，返回 **503 NATIVE_VIEW_UNAVAILABLE**。配置情况下也仅在完整新帧抵达并再验后写 QFV1，不启动 Web worker；无权限则显式拒绝。
5. **三端衔接**：Apple ProductNativeWire 与 Windows product-readonly 当前写死旧网页路径，下一版只在正式 app composition 接线时改到此新路径，不能往原浏览器请求套新票。Windows 需在主进程用无浏览器头的原生 TLS，请求响应绑定同一活跃票及作用域后做精准 UI 投影。Apple 绑定同原账号、原设备和修订字符串。Android QfrNativeProductPort 仍由已有可信 bootstrap 维护 marker 与 freshLogin；当前页的整数 access 需要从完整修订串做无碰撞的本地代次映射，不能截短成可冒用的凭据。未做各端的正式注入，不复用 Web cookie 或旧可见设备/用户名，不制造预检查通过的画面。断网、取消后不自动换设备。

## 原生像素的单独边界

既有 317d0f2 Web-only worker 不能读取软件票。普通 open_session 没有同样的范围比对，仍禁止拿来替代。配套 Software 只读候选另加专用 QFCT 标签、签名域/公钥与当前权威；见 NATIVE-SOFTWARE-VIEW.zh-Hans.md。默认不装配生产登录、签发或宿主，不能称真实设备已连通。

## 验证

Node 24.24.0 + SQLite，OpenSSL 本机一次性真实 TLS 与 HTTP 拒绝对照。源码运行：
```
node --test server/product-session/native-gateway.test.cjs
node --test server/product-session/*.test.cjs
```

临时本机 socket、真实 SQLite/签名/权限解释器、旧 license-core 资格读与实际 ext 路由。上游账号签认/App 登记与设备名称状态为测试夹具；没有私钥或数据库装进包。覆盖重放/重启、错角色、跨账号同名、App 锁定凭据、登出、真实到期、撤权竞态与连接取消。已授权设备的重验成功不等于首帧；不装配专用 worker 时媒体拒绝。
