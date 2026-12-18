# QFRemote 3.0 · 软件端原生实时只读媒体候选

**源码及隔离联测，不是正式生产通道。** 在已经实际接入的原生 HTTPS 身份、目录和重验基础上，增加严格 Software 只读画面；没有键鼠、命令、文件、剪贴板、外部 AI 或 Mesh 回退。端侧此前的默认关闭状态不变，未部署、未签名、不宣称真机。

## 已实际验证的链路

这条隔离链经过：原生客户端真实本机 TLS → 既有 native/v1 精确 App 登录与非重放证明 → 实际 software SQLite 授权发行、签名验证与冻结资格计算 → 受 pin、仅固定 Software 格式的私有 stdio worker → 实际 Rust Software QFCT 服务端 → 合成捕获宿主真实出帧 → HTTPS QFV1。QFCT 介质为内存，新软件连接真正经单设备票据验证、协议握手、解码及原有绑定首帧回执；它不是物理电脑、上线 CA 或现网软件签认。输入源仍模拟且验证注入数为零。

- Software 原生开通新增 QFCT 50/51，与原 Web 48/49 分离。专用签名域为 QFCORE-SOFTWARE-VIEW-TOKEN-v1，与通用/Web token 私钥角色隔离；旧域票即使由同一临时测试钥签也不通过。Software 主机以单独配置公钥、当前独立 Policy 和实际设备注册 ACL 核准；只接受指定设备、现登录 ID/代次、绑定修订、资格修订和撤权序号。通用 OPEN、Web OPEN、跨角色或任何恢复不能转进该通道。
- 私有进程 QFSJ/QFS1 和 Web QFWJ/QFW1 区分，外部 HTTPS 仍只出 QFV1 完整画素，程序不把账号、登录、原生票、密钥、操作权限或恢复句柄发给 App 显示层或合成宿主。软件内部真签票只走继承管道，TLS 传到受信核心；无媒体可恢复令牌。仅当前受信后端装配的 Software transport 可进路由。
- 同一账号至多一路，全局至多四路，每帧限 960×540 RGBA，最多 20 秒。开之前、空闲期、读取前后及将完整像素写给 HTTPS 前再查当前设备/许可证/撤权和原生短票；断开或异常立刻止流（已发数据无法追溯）。第 1 帧撤权竞态获 0 帧；第 2 帧竞态获且仅获先前第 1 帧，即使独立 Rust **测试镜像**暂未收到撤权，HTTP 也不发这张滞后画面。原生进程结束确认中继为 0、设备不忙、输入为 0。
- 生产级参数缺失继续拒绝。真实批准的正常原生登录、实际可信设备注册/ACL、正式 Software view token 发行签名和同步读取的独立 Rust 权威，真实 CA/发撤配置、四端 App 注入及真机均未提供。测试身份签认、软件票/root verifier、目录卡片、宿主图像均是隔离夹具，不作为真实用户的生产证据。

## 配套边界与端侧差别

固定 POST /license/api/qfcore/native/v1；生产端点只有受批准 composition 才能挂，网页请求、Cookie、窗口 JavaScript 和旧 Web 连续性证明不作原生鉴权。view 参数仍是精确唯一 deviceId，不从 UI 账号或名称换绑定。只有一个完整真新帧通过检查才发 HTTP 200 / application/vnd.qfr.view-rgba.v1；打开失败或没有授权源不发帧。启动了临时本地 worker 不等于生产远控。

- nativeConfig.softwareView 必须是 createSoftwareReadonlyProcessTransport 产生的受限对象；要求受保护 worker 文件及 SHA、本机信任配置、已钉地址/叶指纹和独立 authorizeSoftwareView 签发角色。生产工件为独立 feature software-view-worker 选择的 qfcore-software-view，专用内存夹具 binary 不能代替产品 worker。
- QFCore ServerConfig::require_product_software_view 需独立正式公钥和 ProductDesktopAuthority.current ACL；直接选用旧的 require_product_desktop(Software,...) 不配专用 signer 则拒绝。无默认供应者，绝不从请求建立信任。正式 CA 证书、撤权流和设备注册来源另行验真。
- Windows/Apple 既有候选仍把媒体路径固定在网页 URL，需由独立受信 app composition 改钉上面原生路径并绑定原生票、客户端公钥、修订及请求实际响应。Android 独立 marker 和正常 freshLogin bootstrap 仍要供应，不能把测试身份当登录成功。iPhone/iPad 小窗等真机未做。这两份源码补丁不修改三端原生 UI 或上架默认。
- 不支持上次媒体流的持续恢复，不发 Web 连续性凭证。切回时需要重新核验同一个真实软件登录/设备/权限，再新开。未试真实操作系统后台、真正长时远控或物理设备清退。

## 重放

QFCore 基线 317d0f2e548bb16182e08884891105e0633a4fad（树 38c7d00c281847b998a5b25426eb5fce08ca2623）。QFR 基线冻结 52633454c9e09fa5141311cab86468a7274a172e + 原 QFR 01–06 浏览器/授权层 + QFR-Native-HTTPS-Readonly-Authority 原生适配补丁（SHA f7ba3036c71c474aac362cbc87a66f043b4059d8e3588be0df9835c059f5f406）。现有浏览器前台 1728 可另叠，不将其视为软件权限。分别按各目录 SHA 核验后 git apply --check、git apply，验证 AFTER 文件；无下载、推送、签发或部署。

在 QFCore 工作树（已锁定依赖，Rust 1.100.0、protoc 30.2）：

```sh
cargo test --offline --locked -p qfcore-e2e --test product_readonly_scope
cargo build --offline --locked -p qfcore-e2e --example software-view-memory-worker --example web-view-memory-worker
cargo build --offline --locked -p qfcore-controller --features software-view-worker --bin qfcore-software-view
```

在 QFR 工作树（Node 24.24.0 含 SQLite、openssl，使用上述测试例子）：

```sh
QFR_SOFTWARE_MEDIA_TEST_WORKER=/absolute/test/software-view-memory-worker \
QF_NATIVE_WEB_MEMORY_WORKER=/absolute/test/web-view-memory-worker \
node --test server/product-session/*.test.cjs
```

环境变量不配置或 worker 缺失时跳过的媒体测试不算 PASS。真实浏览器 Web 回归用另行固定的本机 Chromium 验证，不能代替原生设备 UI。ZIP 不含产品/测试二进制、本次签名密钥、真实用户数据或设备。
