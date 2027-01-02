# 第六门 Web 通道接线修复（2027-01-02）

正式验收 2/8（第一、七门），第六门仍 HOLD，不自称正式通过。未合 main、
未部署生产、未改冻结件/版号/下载清单。Apple 排除（3.0.1）。
未碰站长电脑前台。未遇提示词注入。

基线：candidate/gate6-web-shots-20270102 头 68f2b696（其 REPORT.md 实证
两缺口）。本线分支 candidate/gate6-web-wiring-20270102。

## 结论先行

两缺口均已在隔离候选修复并重拍：

1. **纯垫片 cookie 登录链通**：隔离栈启动前清空全部预置 ext 会话
   （sessions.json 置空、删 cookie-full/qfr-ext）。垫片登录只给
   xid/xid.sig → directory 401 UNAUTHENTICATED → SPA 启动调用
   GET /license/api/me 时 ext 铸 qfr_ext（Set-Cookie qfr_ext+qfr_ext_out
   清除标记）→ directory 200，1 台在线。设备页以此 cookie 重拍，
   预置会话口径已撤。
2. **Web 远控真帧通**：openReadonly 真供给 LEA 桥帧。/view 200
   application/vnd.qfr.view-rgba.v1，X-QFR-Channel snapshot，12 秒内
   3 条 QFV1 记录（seq 1→3，864×540，源桌面 1280×800 等比缩放）。
   Chromium 点「查看实时画面（只读）」后 canvas 864×540 已绘制，
   状态「正在查看实时画面（只读，断线后自动接回原设备）」，
   截图可见隔离桌面窗口「gate3 virtual display 1280x800」真帧。
   /session 仍 503 QFCORE_SESSION_UNAVAILABLE——这是 SPA 契约内的
   只读预检（无桌面会话服务，SPA 只接受此 503 或其它错误码，
   QF_VIEW_ON 时点击直走 /view 不经预检），如实登记不冒充。

## 修复内容

- `server/ext/server.js`：/license/api/me 在控制台 xid 鉴权且无存活
  qfr_ext 时 issueSession 铸本站会话（同账号、30 天 TTL、落盘哈希、
  与 /admin/login SSO 同一 issueSession）。手动退出粘性不变
  （resolveAuth 抑制同一 xid，退出后 me/directory 实测均 401）；
  封禁/force-logout 账号不重铸。web assembly 装配时把
  leaRoutes.controls.openReadonly 作为帧源注入（无 LEA 时 /view
  保持诚实 503）。
- `server/product-session/web-authority-assembly.cjs`：deps.openReadonly
  存在时才向 gateway 供给；打开前以注册表把 authority 设备 id 映射回
  LEA 设备并复核 LEA 绑定仍 ACTIVE（同 fetchSelected 口径），帧源只
  收到账号名、LEA 设备 id、gateway 已裁决通道与 abort signal。
- `server/ext/lea/control-session.js`：新增 openReadonly——复核账号
  画面权限开关（master+screen.snapshot）、link.resolve 复核已授权
  桥绑定、link.open 开桥会话、frame/latest 拉真帧；只暴露 next/close，
  无输入路径；不需 LEA 钥、不扣 LEA 配额（账号自己的 Web 查看）；
  grant 2 秒续期、lease 30 秒续期；每帧复核权限与绑定，失败抛错
  诚实报错。健康/回执不拦截（无健康门，静态桌面重发当前真实栅格
  保活，交付序号单调递增）。
- `server/ext/lea/web-readonly-frame.js`（新）：桥帧 JPEG 矩形配方
  解码拼合，要求全覆盖、尺寸/字节上限，缩放至 ≤960×540 RGBA；
  不完整/解码失败抛错，不造帧。JPEG 解码用 vendored jpeg-js 0.4.4
  decoder（BSD-3-Clause，`server/ext/lea/vendor/jpeg-js/`，未改动，
  ext 部署无 npm install 步故不加运行时依赖）。
- 测试 `server/ext/lea/test/web-readonly.test.cjs` 5 项全过
  （拼合/不完整拒绝/缩放/openReadonly 真帧序号与释放/权限与未绑定
  拒绝）；既有 web-authority-assembly+gateway 42 过 1 跳、
  control-session 16 过。

## 隔离重拍原始计数（hidden_files/chain-counts.json、shot-counts.json）

隔离栈复用 gate6-web-shots 状态（账号/付费钥/LEA 绑定/web authority），
ext/shim/register/代理 SPA 用候选 worktree，assistbridge 用 gate3 wt
（gate6 基线桥无回环 mcBase 配置，复用 gate3 物料为既定隔离路径）。
HeadlessChrome 161，1440×900，2027-01-02 15:31–15:33 CST。
隐私遮罩：账号名、设备完整编号模糊。

| 步 | 结果 |
|---|---|
| 预置 ext 会话 | 启动前清空（2 条→0），cookie-full/qfr-ext 删除 |
| 垫片登录 /qf-login | 200，cookie 仅 xid/xid.sig |
| directory（纯垫片 cookie） | 401 UNAUTHENTICATED |
| ext me（SPA 启动调用） | 200，Set-Cookie qfr_ext（铸造） |
| /home/api/stats | 200，deviceCount 1、onlineCount 1 |
| directory（铸造后） | 200，devices 1、online true |
| session 预检 | 503 QFCORE_SESSION_UNAVAILABLE（契约内预检） |
| view snapshot 流 | 200，QFV1 记录 3 条，seq 1→3，864×540，6,303,277 B |
| Chromium 设备行 | rows 1、在线 pill、查看按钮可用 |
| 点击查看后 | canvas 864×540 已绘制，状态实时查看中 |
| 登出后旧 jar me / directory | 401 / 401（退出语义不降） |

## 截图登记（evidence/）

| 图 | 状态 | SHA-256 |
|---|---|---|
| web-devices-1440.png | 纯垫片登录+me 铸造会话后设备页，1 台在线（109,199 B） | 57e4a0932f6a8dde8c9cb62b725c4dc06a411521847289d746ac4bde0904112f |
| web-remote-1440.png | 点连后远控真帧（隔离桌面窗口可见，101,044 B） | 8f79b8bc0e7d1013f90455a49221918c7be52c86d0579ba745988d2be78cc6c9 |

设备卡名称「QFRemote 设备 29a5」与 platform windows 仍为目录通用
回退名（LEA 台账无名称/平台来源），如实登记。

## 收尾与还剩什么

隔离进程已全停，端口 8448/18099/18443/18444/18445/18446/18450/
18460/19222 实测全关。

还剩：安卓远控/Pro/触控板实图、Windows 装后实图仍缺（见 gate26
登记）；Web 视频通道（Pro）帧源与快照同源拉帧（gateway 裁决通道、
帧率随源帧到达），未做 Pro 视频流隔离实拍；生产装配（web authority
配置/ingress 密钥/nginx 剥头）仍待部署批准，本线未部署。
第六门正式结论待复审，本线不自签。
