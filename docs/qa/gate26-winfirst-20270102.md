# Gate26 Windows 装后首屏登记（2027-01-02）

正式口径不自签：本件只登记证据，不改变正式验收状态（任务下达时 1/8，
二、六门 HOLD）。未合 main、未部署、未签名正式版、未改冻结件/版号。
B2 未批准，不自批。Apple 排除。未碰用户电脑前台。

## 来源包（同版，未重打）

- 包：QFRemote-Setup-v3.0.0.exe，173,106,552 B
- SHA-256：2717efc67babc7bda8ce8e1ad4fae25977c463f0b7663ebca07fd616efd2692b
- 来源：Gate2 CI run 53237561267 的 artifact
  `gate2-windows-installer-a4c36cb59f52d503657e1af8b460fe7501366dae`，
  本工作流下载后先核 SHA-256 与登记值一致才安装（不一致即拒绝）。
- 包画像沿用 gate26-merge 登记（release-gate 全过），本轮未重测画像。

## 环境与过程

- 分支 candidate/gate26-winfirst-20270102（基 045aac32），
  工作流 .github/workflows/gate26-winfirst.yml，windows-latest runner，
  桌面 1024x768，账号 runneradmin（管理员令牌）。
- run 53241329639（头 9c345501）：静默安装挂死约 24 分钟未退出，
  人工取消。挂死原因未定位（同包同法第二轮正常），登记为偶发。
- run 53243855327（头 bbf8522e）：success。静默安装
  `/S /D=C:\QFRemote`，20 秒轮询内 installer_exit=0，
  qf-install-report.json status=ok version=3.0.0，
  qfr-verify.log：LEA-INSTALL ok 76 files verified。
  装后应用由安装器自动拉起（默认参数，未加 --disable-gpu），
  主窗口标题「QFRemote · 我的设备」，QFRLEA 进程在跑。

## 首屏图（真绘制，非黑屏）

| 图 | 尺寸 | 字节 | SHA-256 | 非黑% | 平均亮度 | 蓝像素% |
|---|---|---|---|---|---|---|
| win-first-window-t1.png（PrintWindow 窗口图，默认启动） | 980x720 | 42,156 | cd9641ced407dfb26cff98cb6994ff37c27c10e57a5eae78cec733c60773d913 | 99.59 | 247.2 | 0.644 |
| win-first-full-t1.png（全屏，默认启动） | 1024x768 | 105,807 | 6e5b98b49f27ba0ae6119b8a69be5070939f04e6fe0c2961b5f8c256e81f7bab | 97.55 | 234.96 | 2.206（含 Windows 任务栏/桌面） |
| win-first-window-nogpu.png（--disable-gpu 对照） | 980x720 | 42,156 | cd9641ced407dfb26cff98cb6994ff37c27c10e57a5eae78cec733c60773d913 | 99.59 | 247.2 | 0.644 |
| win-desktop-before-install.png（装前桌面，截图通道自证） | 1024x768 | 258,964 | 2eab580f2ac6324a46adf91291863e81856dd5f98c574f9d78d1a7b4e95804fa | 41.3 | 63.83 | - |

- t1/t2 两次窗口图哈希相同，画面稳定；默认启动与 --disable-gpu
  窗口图哈希相同，绘制不依赖该参数。
- 画面内容（亲眼核验）：黑白灰界面，顶栏 QFRemote 标志＋「只读模式」，
  主区「我的设备」＋「刷新设备」，卡片文案「本版本尚未接入账号与
  设备服务」及官网帮助地址 https://qfremote.top/help/#contact 。
  即：装后首屏能真绘制，但当前包首屏是只读/未接入账号服务的
  提示页，不是登录页或设备列表实功能页——此为现状登记，
  是否满足二/六门由复审判定，本件不下结论。
- artifact：gate26-winfirst-shots-bbf8522ea6b6501975f0637509b0e94cef147597
  （run 53243855327，保留 14 天），含图、install-poll、processes、
  image-stats、qf-install-report.json、qfr-verify 日志。

## 还剩

- 首轮安装挂死偶发原因未定位（第二轮同法 20 秒内装完）。
- 首屏为只读提示页：账号/设备服务未接入的现状是否卡二/六门，
  待噜噜复审；登录后设备/远控实图仍缺（本轮未登录、无账号注入）。
- B2 批准仍待站长；正式状态不因本件改变。
