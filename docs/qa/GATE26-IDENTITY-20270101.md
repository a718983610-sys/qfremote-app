# 第2/6门同版身份对照表（2027-01-01 A线）

正式仍 0/8、不自签，未合 main、未部署、未签名发布。本表只对身份：
第2门 Windows 包 / B2、第6门截图、三端缺图缺图标逐项对齐，
不拿旧包截图冒充新包、不拿渲染页冒充装后首屏。

## 一、四棵树的身份（git 实测）

| 树 | 分支 | 头 | 相对锁定头 |
|---|---|---|---|
| 锁定头 | candidate/gate1-locked-20261231 | e3e4d310 | 基准 |
| 第2门 | candidate/gate2-b2-fault-rollback-20270101 | bc1aa34e | e3e4d310 之上 7 提交（退役标记/事务回滚/B2钉版） |
| 第6门审美 | candidate/gate6-aesthetic-20270101 | c3c0e56f | 基 e3e4d310 |
| 第6门Win实图 | candidate/gate6-winshot-20270101 | c8c648ca | 基 801d7a53（其祖先含 e3e4d310），仅 1 提交（欢迎位图修复） |

结论：四树同源（共同祖先含 e3e4d310），但**不是同一棵树**：
第2门树没有第6门欢迎位图修复，第6门两树没有第2门事务回滚/B2。
合并成一棵同版树之前，第2门证据与第6门证据不能互认同版包。

## 二、版本源对照（blob 哈希实测，四树逐件）

| 件 | 四树 blob | 判定 |
|---|---|---|
| version.json（3.0.0+30001 唯一源） | 946685812a9a ×4 | 同版 ✓ |
| android-app/pubspec.yaml | 83c565c98596 ×4 | 同版 ✓ |
| windows/package.json | 锁定/审美/winshot=b98f64b5b2f3；第2门=4f7bea1a2165 | 差异仅删 agent-heal 两件打包清单（退役摘净），版本号未动 ✓可解释 |

## 三、Windows 包身份（三个包不是一个包）

| 包 | 来源 | Setup SHA-256 | 用途/状态 |
|---|---|---|---|
| 旧包 | run 53003018804 | 9dc921ee6976f297089fd594c0d3ba4e0e4e0eabcd874fe292c5e1807f9ee6c1 | 第6门安装器实图拍的就是它（欢迎页蓝 3.05%） |
| 中包 | run 53017844184（16c61673） | 1266f57d51f2dad31ff7baaf0b1f282c3b825ec71496438ec33ee619ba9011ca | 退役标记清零+真升降级 24/24 |
| 新包 | run 53095374678（bc1aa34e） | 7da478be54526a8246f6165531d5d9f88d3bf6bf3f1bf4ac7028077ca70f8510 | B2钉版+故障回滚 32/32，当前第2门正本包 |

缺口（实测）：
1. 新包 7da478be **不含**欢迎页黑白位图修复（installer-welcome.bmp /
   installer-header.bmp 只在 winshot 树 c8c648ca，锁定/第2门/审美三树
   均 MISSING；两层 nsi 在本树无 WELCOMEFINISHPAGE_BITMAP 宏）。
   即新包欢迎页仍是 NSIS 默认深蓝位图，第6门蓝 3.05% 问题在新包上未修。
2. winshot 修复后图（win-06，蓝 0.17%）是本地重打外层
   （外层 sha 159a7c62…、内层沿用旧 ed14a173…），不是任一 CI 全包。
3. 闭环动作（待做，不在本表冒充）：把 winshot 1 提交并入第2门树 →
   CI 全包重打 → 新 Setup SHA 登记 → 用新包重拍安装器全页+装后首屏，
   第2/6门才共用同一个包身份。

## 四、B2 身份（第2门）

- 清单 tools/win-package-check/b2-companions-sha256.json，12 件哈希
  CI run 53093767811 实测填实、53095374678 复核 12/12 一致，
  status=PENDING_PARENT_B2（未自批，噜噜明示不批 B2/不授权部署）。
- 12 件：QFRLEA.exe 8a9d4740…、qf-lea-client.exe 166fb2cb…、
  QFLockService.exe 6f9f7da6…、qf-lockctl.exe 4b262964…、
  QFLockUI.exe ed7171c8…、qf-lockupdater.exe 2fc4bb6d…、
  install-lea.ps1 250e30dd…、install-system-services.ps1 e4f06e5c…、
  privacy-lock 三脚本+manifest 161f7e18…/2ae69361…/0a2cfd0c…/99e52c43…
  （全哈希见批准材料 docs/qa/GATE2-B2-APPROVAL-20270101.md）。
- 缺件（如实）：QFSysHelper.exe / QFUserHelper.exe 不在 B2 12 件内，
  待批准人定是否扩清单；仓库内伴随 PE 与 CI 重编件哈希不同，
  清单钉 CI 重编件。

## 五、三端图标对照（blob 实测，四树全同）

| 端 | 件 | blob/SHA | 状态 |
|---|---|---|---|
| Windows | windows/icon.ico = windows/build/icon.ico | blob 4a8364e6cfcf，SHA d3f9c7c0… | 有，安装器/卸载器/快捷方式同引 ✓ |
| Windows | windows/build/icon-1024.png | SHA 6ce743f4… = 品牌正本 icon-1024-v3-new.png 逐字节一致 | 有 ✓ |
| Windows | windows/build/icon.png / icon-pro.png | blob fa30d1e9 / e3bb8e57 | 有；**缺 icon-pro.ico**（Pro 换图标无 .ico 件，任务栏/快捷方式 Pro 态无源） |
| Android | mipmap 五档 ic_launcher / ic_launcher_pro / ic_launcher_round | xxxhdpi blob 87bc4f43 / 7e0ae0c3 | 有；**缺 ic_launcher_pro_round**（Manifest Pro activity roundIcon 回退用方形 pro 图）；无 adaptive-icon anydpi xml |
| 网页 | server/webapp/favicon-6039b948.ico、website favicon.ico/16/32 | blob a08902b3 / af85c7b1 | 有；**缺 Pro favicon**（webapp 有 theme/icon-pro-1024.png 与切换逻辑，favicon 层无 Pro 件） |
| Apple | AppIcon + AppIconPro 全档 | — | 有（3.0.1，不计三端） |

四树图标 blob 逐件相同：图标层同版成立，缺的是上表三处 Pro/round 件，
不是版本漂移。

## 六、截图身份与缺图清单（SHA-256 实测登记）

第6门审美 9 图（evidence 原件，哈希本轮实测）：
android-01-first 202fad5d…、android-02-login 9d325111…、
android-03-device-empty 552a680a…、android-04-offline 7e9017a4…、
web-01-home-1440 233f2787…、web-02-error-390 d90864ad…、
site-01-home-1440 833d864e…、site-02-pricing-1440 e4d24db7…、
win-01-devices-1280 337a25c4…（渲染页隔离图，非装后首屏）。

Win 实图（旧包 9dc921ee）：语言页 c9f7ca35…、欢迎页(修前) 91108386…、
目录页(修前) d0ef28e3…、欢迎页(修后本地外层) 909549d4…、
目录页(修后) 14760a0f…。

身份注记：
- 安卓 4 图来自隔离定义 APK a8c7810a…（run 53018521025），
  不是锁定 APK 11805d0c…，更不是正式包；图与包的对应关系只能按
  「同源隔离包」登记，不能写同版正式包。
- 网页/官网 4 图为锁定头本地隔离服务截图，无包哈希可绑。
- Windows 装后首屏图**缺**：Wine 下 Electron 进程存活但无可见窗口，
  win-app* 均为空桌面（6118 B 同图），不冒充。

三端缺图（逐项，补拍前第6门不闭）：
| 端 | 缺图 |
|---|---|
| Windows | 装后应用首屏、登录态、设备列表、远控画面、空/错态（全缺，仅安装器页+渲染页） |
| Android | 远控画面、Pro 黑金态实图（仅金像素统计）、触控板态 |
| 网页 | 登录态设备列表、远控画面（仅未登录错误态+官网页） |

## 七、判定

- 同版成立部分：版本源、图标 blob、三端版本号 3.0.0+30001。
- 同版不成立部分：Windows 包三包并存、欢迎位图修复未进第2门新包、
  安卓截图包≠锁定包、网页图无包身份、装后首屏与三端远控图缺。
- 下一步唯一闭环：winshot 提交并入第2门树→CI 全包重打登记新 SHA→
  新包重拍 Windows 全页+首屏；安卓用锁定/新同版包重拍含远控；
  网页登录态补拍；Pro 图标三缺件补齐或登记豁免。B2 批准仍待人。
- 正式仍 0/8，本表不签任何一门。
