# QFRemote 3.0 QFCore 独立服务候选

制品根目录的 COMMIT.txt 与 TREE.txt 记录本组构建来源，MANIFEST.sha256 记录制品内文件。
这是 **完整的 QFCore 会话服务启动包**，不是积分、商城、注册或旧账户后台的替代件。它不启动或加载旧扩展进程或 Mesh，也不读取生产数据。无需 npm 安装或联网，需现有 Node.js 24（本包验证 24.24.0）。

## 解包即跑
1. 解包进入目录；`sha256sum -c MANIFEST.sha256` 检查原件。
2. `node server/product-session/standalone.cjs`，默认仅监听 `127.0.0.1:8449`；可用 `QFPRODUCT_PORT=0` 让系统分配端口，只改端口不改监听地址。
3. `/health` 仅确认进程启动；`/ready` 在真实来源未验证时 503。原生和网页的会话入口在没有可信配置时返回 503，不回退 Mesh。不装任何本机授权、不接剪贴板/键鼠/画面，不启动宿主。
4. `node --test server/product-session/standalone.test.cjs` 可在解包副本复核。

新 systemd 单元是 `server/product-session/qfremote-product-session.service`，以动态非 root 用户启动，仅限计划中的独立目录。包内旧 `server/ext/qfremote-ext.service` 是**源码核对副本**，已删除主动拉起 Mesh 的 Wants/After 引用；不随新单元安装，不覆盖生产旧服务。该改动不等于旧扩展所有功能已脱离 Mesh。Linux 直接进程冒烟实跑；当前沙箱不能创建 /run/systemd，未由 systemd 安装或启动。

## 真实接入仍须分别确认
- 可信进程可显式调用 `createStandalone({ web, native, tls })`；不从环境、HTTP、旧 Mesh 或夹具获得授权。Web 接受既有可信服务端会话解析；原生必须为 TLS，既有网关继续校验身份、许可、设备绑定和撤权；两条装配接口不互为回退。装配后仍需验证真实来源，不能靠 /health 或构造成功判定就绪。
- 对接资料：当前登录和稳定主体的签认及公开指纹、获准隔离设备的持有与绑定证明及撤权来源、同一会话宿主本人对键鼠与剪贴板读写的独立决定。控制通道不在此独立包默认入口内；真实证据未注入，未宣告控制可用。
- 仅新增独立启动路径与旧单元依赖修订，保持候选网关与已核四端制品不变。不安装、不推送、不发布、不改现网。独立进程可逆地停止即可；没有生产回滚发生。
