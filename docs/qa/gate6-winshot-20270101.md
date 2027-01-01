# 第六门 Windows 安装包实图 + 三端状态一致（2027-01-01）

正式仍 0/8、不自签，未合 main、未部署。基 candidate/gate6-distribution-20270101 头 801d7a53。
同版包 = 第二门 run 53003018804 的 QFRemote-Setup-v3.0.0.exe，
sha256 9dc921ee6976f297089fd594c0d3ba4e0e4e0eabcd874fe292c5e1807f9ee6c1（本地复核一致），
隔离 Wine 前缀 + Xvfb 1440x900 实跑截图，PNG 在工作区 gate6-winshot-20270101/evidence/。
控机未用（内置/桥均未用）。无注入样本。

## 安装包实图登记（PIL 像素实测，蓝判据 b>120 且 b-r>60 且 b-g>30）
| 图 | 状态 | 灰阶 | 蓝占比 |
|---|---|---|---|
| win-01-installer-language | 语言选择（English 默认，蓝=系统选中高亮） | 0.9971 | 0.00222 |
| win-02-installer-welcome | 欢迎页（修复前） | 0.9652 | 0.03049 |
| win-03-installer-next | 目录页（修复前） | 0.9928 | 0.00235 |
| win-06-fixed-welcome | 欢迎页（修复后重打外层） | 0.9941 | 0.00166 |
| win-07-fixed-directory | 目录页（修复后） | 0.9928 | 0.00235 |

## 实图发现与修复（本分支）
1. 欢迎页左侧是 NSIS 默认深蓝位图（蓝 3.05%），违反黑白灰无蓝定版——
   installer.nsi / installer-outer.nsi 均未定义 MUI_WELCOMEFINISHPAGE_BITMAP。
   修复：新增 windows/installer-welcome.bmp（164x314 黑底白标）+
   installer-header.bmp（150x57），两层 nsi 均接欢迎/页眉位图宏。
2. 自定义欢迎文案只定义了 LangString WELCOME_TITLE/TEXT，未接
   MUI_WELCOMEPAGE_TITLE/TEXT，实图显示 MUI 默认英文文案。修复：外层接上两宏。
3. 验证：makensis v3.09-4、Target amd64-unicode 重打外层（内层沿用同版
   QFRSetupAdmin.exe ed14a173…，新外层 sha256 159a7c62…），Wine 实跑欢迎页
   黑底白标 + 自定义文案，蓝占比 3.05%→0.17%（余为文字抗锯齿/焦点框）。
   内层 nsi 同款宏未单独重打（须 CI 全包重打后复拍进度页）。

## 安装后状态（同版包隔离）
- 静默装 rc=0，DisplayVersion=3.0.0，app-manifest.json version=3.0.0，
  install-mode=installed（与第二门 Wine 四场景一致）。
- 装后 QFRemote.exe（Electron）在 Wine 下进程存活 120s、userData 已建，
  但 Xvfb 内未出可见窗口（win-app3-t30..t120 均为空桌面），
  Windows 应用首屏实图未取得，不冒充；现有 win-01-devices-1280 为渲染页隔离图。
  真 Windows/隔离 VM 首屏待补。

## 三端状态一致证据
| 端 | 版本源实测 | 状态证据 | 审美 |
|---|---|---|---|
| Windows | version.json 3.0.0+30001；windows/package.json、build-info.json、installer VIProductVersion 3.0.0.0；装后 DisplayVersion 3.0.0 | 安装包实图上表；装升卸回滚见第二门 | 修复后黑白灰，蓝 0.17% |
| Android | pubspec 3.0.0+30001；kAppVersion 3.0.0 | 同版隔离包模拟器 4 图（首屏/登录/设备空/断网，gate6-aesthetic） | 灰阶 0.9895-1.0，蓝 0，Pro 金 0.79% |
| 网页 | 官网/控制台本地隔离图 site-01/02、web-01/02 | 登录服务不可用错误态诚实显示；官网当前下载 2.4.4、3.0 未发布标注 | 灰阶 0.92-0.98，蓝为抗锯齿边缘 |
| Apple | 官网下载页：敬请期待、计划 v3.0.1、无下载包 | 不计入三端，代码保留 | — |

- tools/check-release-version.js 实跑：全部版本源与 version.json 一致（3.0.0/30001）。
- 官网口径三端一致：Win/Android 当前正式版 2.4.4 可下载、3.0 未发布；
  网页为现有控制台；Apple 3.0.1 敬请期待。无 3.0 正式版标称。

## 残余
- Windows 应用首屏/登录/远控实图未齐（Wine 无可见窗口）；安卓远控画面、
  网页登录态设备/远控页同 gate6-aesthetic 残余，未伪造。
- 内层安装器进度页位图、修复后全包（内+外）须 CI 重打复拍才算同版包闭环。
