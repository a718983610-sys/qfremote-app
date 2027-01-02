# 第八门 assistbridge QFCore 通道候选（2027-01-02）

正式现 2/8（一、七门过），八门 HOLD，不自称通过。未合 main、未切生产、
未删 MC、未部署现网、未改冻结件/版号/下载清单，Apple 排除。

## 做了什么

- 新增 `server/assistbridge/src/qfcore-channel.js`：QFCore 通道适配层。
  经 qfcore-controller 二进制（QUIC）连 QFCore server，提供
  listDevices / connectFrames / clipboardGet / clipboardSet /
  fileGet / filePut；无 shell 拼命令，超时与 AbortSignal 贯穿，
  失败如实抛出、绝不静默回退旧通道。
- `mc-session.js` 三个旧通道入口（login/connectControl/connectRelay）
  加守卫：`QFR_BRIDGE_TRANSPORT=qfcore` 时一律拒绝拨号
  （LEGACY_TRANSPORT_DISABLED），保证 qfcore 模式零 8443 依赖。
- `config.js` 新增 transport（默认 legacy，生产行为不变）与
  qfcoreServer/qfcoreControllerBin/qfcoreProvisionFile/
  qfcoreServerCertDer/qfcoreAllowTestKeys/qfcoreAccount 配置项。
  非隔离模式必须 provision 文件 + 证书 pin，缺一 fail-closed。
- 测试 `tests/qfcore-channel.test.cjs` 6/6 过：默认 legacy、显式
  qfcore、守卫三入口拒绝、配置 fail-closed、设备列表与帧摘要解析、
  controller 失败不回退、参数无 8443/control.ashx/meshrelay。

## 隔离真跑（东京，只走隔离端口，未碰生产）

- 对既有隔离实例 127.0.0.1:19443 经适配层 listDevices：到达
  QFCore server 并被拒 AUTH_REQUIRED（旧 provision 令牌已失效），
  证明适配层真拨 QFCore、无旧通道回退；未证明登录后全链。
- 新起隔离实例 127.0.0.1:19444（正式 provision 口径）：server
  listening、agent 注册 dev-1 成功（device_registered），controller
  因无有效账号令牌被关。东京隔离目录无 qfcore-account 签发工具，
  无法新签令牌；release 构建拒绝 test-keys（设计如此）。
- 因此登录/绑机/画面/键鼠/文件/剪贴板/断线重连的适配层全链
  本轮未跑通，不冒充。QFCore 本体全链证据仍以
  candidate/gate8-qfcore-20270101（3292830b）与 2027-01-01 东京
  隔离联调为准（agent 重连约 22 秒、connect 5 帧 gaps=0）。

## nginx 托管迁移方案（待切流批准，未执行）

现状：nginx dl/release.json 仍 proxy 8443（旧 relay 托管下载与
版本清单）。迁移分三步，每步可回滚：

1. 静态托管先行：dl/ 与 release.json 改由 nginx 直接 serve
   本地目录（与现 8443 返回字节逐件核对 SHA 后切换），8443
   只保留 relay 用途。回滚：恢复 proxy 配置 reload。
2. 桥通道切换：assistbridge 配置 transport=qfcore +
   qfcore* 字段指向 QFCore server（先隔离端口冒烟：设备列表、
   帧、剪贴板、文件、重连），观察期旧通道保持可回切
   （改回 transport=legacy 重启桥）。
3. 旧 relay 下线：确认无流量后停 8443 服务、删 nginx proxy
   残留、复扫运行连接零 8443。回滚窗口内保留旧服务与配置
   备份；删本体在观察期后另行批准执行。

## 切流需要站长批什么

1. 账号令牌签发路径：把 qfcore-account 放入隔离/生产工具链，
   或由账号服务签发桥专用令牌（kid、绑定设备、有效期）。
2. nginx dl/release.json 静态托管切换（第 1 步）批准。
3. assistbridge transport=qfcore 切流批准（第 2 步，含观察期
   与回切口径）。
4. 旧 relay 停服与删本体批准（第 3 步，观察期后）。

## 还剩

- 有效令牌下适配层全链真跑（登录/绑机/画面/键鼠/文件/剪贴板/
  断线重连）与同版包逐成员复扫。
- 键鼠输入经适配层：controller CLI 现无输入命令，须 QFCore
  侧补输入入口或桥直连 session API 后再接。
- H.264 硬件未验、东京无 ffmpeg 仍 diff-rle（既有登记）。
