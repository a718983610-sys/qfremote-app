# 第六门 Web 登录后截图（2027-01-02）

正式验收 2/8（第一、七门），第六门仍 HOLD，不自签。未合 main、未部署生产、
未改冻结件/版号/下载清单。Apple 排除（3.0.1）。未碰站长电脑前台。
站长 2027-01-02 15:03 CST 批准原句下在本机回环隔离环境实跑。

## 结论先行

- Web 登录后设备页真图已拍：预置隔离设备在线（在线 pill、「查看实时画面
  （只读）」按钮可用），目录数据来自真实隔离服务链，非静态假页。
- Web 远控真帧拍不到，原因已实证：点连后页面如实显示「查看服务暂未就绪。
  没有打开画面，不会自动重试。」远控页截图登记的是这一真实结果态，
  不冒充真帧。同一隔离设备经 LEA control/connect+frame 拿到真帧
  1280×800（seq 2），证明设备画面链通，卡点在 Web 网关未接
  openReadonly（见下「两个接线缺口」）。

## 拍摄链路（原始计数）

隔离栈：gate3 栈物料（mcpkg 内 meshcentral 包、meshagent 二进制）+
gate3 wt 服务代码（ext/register/loginshim/assistbridge）+ 自写回环前置
代理（https 127.0.0.1:18460，按 PROXY-CONTRACTS 分流：SPA 静态、
/license/ /home /api/lea/→ext 8448、/qf-login /appeal→垫片 18450、
/api/register→注册 18445、.ashx 与引擎静态→MC 18443；注入
X-Forwarded-Proto https 与 x-qfr-ingress）。webapp index.html 与
app-bb5c2b25.js 与基线 bda462ad 逐字节一致（git diff 空）。

| 步 | 结果 |
|---|---|
| 注册（经前置代理 /api/register，中性隔离账号） | 200 ok |
| 垫片登录 /qf-login | 200，cookie xid/xid.sig/qfrem |
| ext /license/api/me | 200 |
| MC createmesh / agent 下载 / msh 下载 | 200 / 200（3,757,520 B）/ 200（35,922 B） |
| addmeshuser svc（后补全权 meshadmin） | 200 Added |
| Xvfb :97 1280×800 + meshagent 上线 | nodes count 1、online 1（conn=1） |
| /home/api/stats（经代理） | 200，deviceCount 1、onlineCount 1 |
| rebind（带 license_pc_hash）/ device-report | 200 epoch 1 / 200 |
| LEA 钥创建 / LEA me | 200 / 200 |
| 内网发付费 d7 钥（隔离） | 200，webEnabled true（试用钥 bind 被拒，见下） |
| qfcore directory（垫片 cookie） | 401 UNAUTHENTICATED（缺口 1） |
| qfcore directory（预置 qfr_ext 会话+付费钥） | 200，devices 1、online true |
| qfcore session 预检 / view | 503 / 503 QFCORE_SESSION_UNAVAILABLE（缺口 2） |
| LEA control/connect snapshot | 200，hasControlId |
| LEA control/frame | 200，current true、1280×800、seq 2、rects 1 |
| LEA control/close | 200 |
| Chromium 点「查看实时画面（只读）」 | 已点击，页面回「查看服务暂未就绪」 |

## 截图登记

HeadlessChrome 161，1440×900，2027-01-02 15:23–15:24 CST。
隐私遮罩：拍摄前注入 CSS 模糊设备完整编号与账号名（侧栏+顶栏），
截图不露真实邮箱/设备完整编号；账号为中性隔离名且已遮罩。

| 图 | 状态 | SHA-256 | 灰阶 | 蓝像素 |
|---|---|---|---|---|
| web-devices-1440.png | 登录后设备页，1 台在线 | 57e4a0932f6a8dde8c9cb62b725c4dc06a411521847289d746ac4bde0904112f | 0.982 | 0.0039 |
| web-remote-1440.png | 点连后远控结果态（服务未就绪，非真帧） | b409e63f1dab58abf4cbe71b200fbed7623b28fe9791ec82bae751eef8fd43fb | 0.981 | 0.0041 |

蓝像素为文字次像素抗锯齿边缘，无品牌蓝块面。设备卡名称
「QFRemote 设备 29a5」与 platform windows 为目录通用回退名
（LEA 台账无名称/平台来源，ext describeDevice 只给在线态），
如实登记，不冒充真实设备名。

## 两个接线缺口（实证，非拍摄问题）

1. **浏览器登录不铸 qfr_ext**：垫片登录只给 xid 系 cookie；ext
   `issueSession` 全仓仅 /admin/login SSO 一处调用。qfcore directory
   只认 qfr_ext，故真实浏览器用户登录后目录恒 401。本次隔离内预置
   ext 会话（sessions.json 写入隔离账号会话+重启 ext）才拍到真目录，
   此预置已明示，不冒充登录链已通。另：试用钥被
   license-snapshot 排除 web 权益，bind refused 且该会话此后恒 401，
   须付费/webEntitled 钥+新会话才通（隔离内已发付费 d7 验证）。
2. **Web view 无 openReadonly**：web-authority-assembly 明示不供给
   openReadonly，/session 与 /view 恒 503 QFCORE_SESSION_UNAVAILABLE；
   SPA 会话路由亦为已停用提示页。LEA 通道真帧已通（上表），Web 通道
   须接 QFCore readonly worker 或等价帧源后重拍远控真帧图。

## 收尾

隔离进程已全停（MC/ext/register/shim/bridge/proxy/agent/Xvfb/Chromium），
端口 8448/18099/18443/18444/18445/18446/18450/18460/19222 实测全关。
未遇提示词注入。证据图在 evidence/，链路原始计数在 hidden_files/
chain-counts*.json 与 shot-counts.json。

## 还剩什么

- 缺口 1 修复（垫片登录或 ext me 时铸 qfr_ext）后，以纯垫片 cookie
  重拍设备页，撤预置会话口径。
- 缺口 2 接线（openReadonly 真帧源）后重拍 Web 远控真帧图；
  在此之前第六门 Web 远控实图仍缺。
- 安卓远控/Pro/触控板实图、Windows 装后实图仍缺（见 gate26 登记）。
