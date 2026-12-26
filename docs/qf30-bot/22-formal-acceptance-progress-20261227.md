# QFRemote 3.0 正式验收推进记录（2026-12-27 01:46 +08）

结论：本轮不是“只写计划”，已把可在本机/CI真实跑通的缺陷修掉并推远端。仍不能把正式验收写成 8/8：真机、受控生产账号、Windows 受信证书/旧伴随件清零与现网运维回执没有在本环境取得。

## 一、本轮已推送的代码与提交

代码/出包提交为 `40e852687e6a1073cf52eef2900db69527db8299`（GitHub API 发布；本地等价提交 `6ad7b6a4`）。本报告与 `evidence/formal-acceptance-20261227/summary.json` 追加后再推一个证据提交；`feat/qfr30-formal-eight-20261225` 与 `3.0` 两个远端分支头随后指向该证据提交（只增文档，不再改出包代码）。

1. `7b21fc25`：把双通道裁决真正接进 `/fast/open`；补上 Android compile-only staging 漏掉既有 `lib/services/qf_bridge.dart` 的问题。
2. `132bb1c7`：修复快照底部 96 像素缺失根因：屏幕几何从 1920×984 变到 1920×1080 时，旧尺寸 JPEG 被新高度继续当完整快照返回。现在 cmd7 变尺寸即清空旧基线/刷新时钟并更新输入尺寸；`kvm.snapshot()` 校验记录尺寸；`snapshotResponse` 核对 JPEG SOF，不符返回 `dimension-mismatch` 且绝不返回旧像素，桥路由给出 503 `snapshot-dimension-mismatch`，下一次请求重新取关键帧。
3. `050116f3`（API SHA）：官网 Apple 计划版本改为 3.0.1（Windows/Android/网页仍按 3.0 推进，无伪造 IPA）；`android.yml` 允许受保护的 `3.0` 分支运行同一签名 release job。
4. `4438c38d`（API SHA）：按站长口径取消原 17 个官网图位；四个公开页面移除全部 `figure[data-slot]` 占位，不填旧图/示例图；相关静态门禁/测试改为必须 0 个公开图位。
5. `40e85268`（API SHA）：修复正式签名 Android release 构建只输出“Gradle build failed to produce an .apk”：`SessionEnginePolicy` 要求成对声明 `QFR_SESSION_ENGINE`，给 release 步骤显式加 `--dart-define=QFR_SESSION_ENGINE=qfr.legacy.mesh.v1`。这是现有签名策略允许的 3.0 Mesh 候选；native product-session 仍是独立 unsigned 候选。

后续仅测试/证据提交（不改 Android 出包代码）把触控宿主真实执行器并入主分支：`tools/qfr-host-touch/QfHostTouch.ps1`、`server/product-session/touch5-win32-host.cjs` 及其测试。为兼容当前网页/安卓已发的 `leftDown/leftUp/doubleClick/rightClick` 与较新的 `down/up/dclick/rclick/wheel`，`touch5-session.cjs` 与回执作用域同时接受两套动作名；旧 `scroll axis=x` 也会映射为真实横向滚轮。另新增 `real-win32-probe.cjs`（移动 2px 后移回）与 `real-win32-receipt-probe.cjs`（真实点击/滚轮并用临时测试 P-256 密钥签回执）。

再后修复 Windows 本地反馈凭据加载：POSIX mode bits 在 Windows 不存在，原实现必抛 `FEEDBACK_CREDENTIAL_REFUSED`。现在 Windows 分支用真实 NTFS ACL（PowerShell `Get-Acl`）核对：只允许当前用户、SYSTEM、Administrators，所有者须为当前用户，并检查 lstat/fstat inode 防符号链接替换；ACL 放宽给 Everyone 的文件会被拒绝。凭据仍只从受信任启动器给出的绝对路径读取、大小 ≤4096B、字段白名单严格。测试在 Windows 用 `icacls` 真正放宽/恢复 ACL，不靠放宽模式位。

官网入口与发布闸门也已同步到当前实况：Apple 计划 3.0.1 与已取消 17 图后，更新了 `check_website.py`、`test_check_website.py` 中过期的永久档/Apple 文案断言及本地 `/invite/`、尾部斜杠站点链接校验。离线闸门现通过 7 个页面、1 个本地图、2.4.4 两包记录和预览边界；真实 Edge 下 390/1280 宽度、JS 开/关共 4 组发布边界浏览器测试通过。

Windows 安装/升级/负向回执逻辑测试从之前被沙箱拒绝写 `F:\tmp` 的 6 PASS / 9 FAIL，完整权限下重跑变为 **15/15 PASS**。其中 `lea-firstinstall-a1-test.js` 曾因 Windows 没有 `python3` 命令失败，测试已改为 `PYTHON` 环境变量或平台默认解释器；用内置 Python 3 跑通清单生成/校验/篡改/缺失负例。**这组是安装器/更新器逻辑与夹具证据，不是 NSIS 真机安装/卸载残留采样，也没有替代受信 Windows 证书出包。**

## 二、真实 CI 结果（不是本地模拟）

- **Android compile-only**：run [51974307638](https://github.com/a718983610-sys/qfremote-app/actions/runs/51974307638)，head `7b21fc254b65fff611dd6bb8051b26b2652af108`，**completed success**。此前失败的步骤 7（staging 后 analyze/test）已绿；unsigned APK 与 provenance 已上传。
- **Android 正式签名出包**：run [51981104904](https://github.com/a718983610-sys/qfremote-app/actions/runs/51981104904)，`3.0` 分支，head `40e852687e6a1073cf52eef2900db69527db8299`，**completed success**。build 与 release 两个 job 均 success。
  - 正式产物 artifact `QFRemote-v3.0.0-apk`，artifact ID `17925776958`，压缩包 30,909,248 B。
  - 解包 `QFRemote-v3.0.0.apk` 64,325,871 B；`build-channel.json`：version 3.0.0、channel production、commit 40e852687e6a1073cf52eef2900db69527db8299、built_at 2026-12-27T01:30:15+0800。
  - APK SHA-256：`7cb5fae1518402e7930143cd94209b684dc8cae2fac4c55bf98fd8515e963e86`。
  - apksigner V2 正式证书 SHA-256：`a3fde275f46b4e470648c8e3fbc0594ce496eb17b8fa52f4da9bf2af7bbf141f`；工作流输出 `OK 签名复核通过：全部签名者均为正式签名证书`，不是 Android Debug 证书。
  - 原始日志与下载件保存在工作区 `交付证据-20261227-正式验收推进/`（不把大二进制塞进 git）。

## 三、本轮本地实跑回归

Node v24.22.3；测试原文在 `交付证据-20261227-正式验收推进/*.log`：

| 测试 | 结果 |
|---|---|
| `server/assistbridge/tests/video-field-fixes-20261226.test.cjs`（含双通道真实 `/fast/open`、96px geometry） | 9/9 pass |
| `server/assistbridge/tests/frame-plane.test.cjs` | 15/15 pass |
| `server/assistbridge/tests/bridge-deploy-set.test.cjs`（补 `input-wheel.js` 与双通道两文件部署项） | 1/1 pass |
| `server/assistbridge/tests/video-watchdog.test.cjs` | 19/19 pass |
| `server/product-session/channel-choice.test.cjs` | 9/9 pass |
| `server/product-session/channel-open.test.cjs` | 8/8 pass |
| `tests/bot-qf30-site-honesty.test.cjs` | 2/2 pass |
| `website/official/tests/shot-placeholder-browser.test.cjs`（取消 17 图后的静态检查） | 1/1 pass |
| `server/assistbridge/tests/*.test.cjs` 全套（Node 24、补齐 jpeg-js、Windows 设 `HOME` 供 poller 路径） | **192/192 pass，0 fail** |
| `touch5-session/host/receipt/web-touch-gestures/touch5-win32-host` 五文件 | **24/24 pass，0 fail** |
| `server/product-session/feedback.test.cjs`（Windows NTFS ACL 真放宽负例） | **16/16 pass** |
| `server/product-session/feedback-http.test.cjs`（凭据启动器同编号 Inbox 确认） | **4/4 pass** |
| `tools/release/check_website.py` | **PASS**：7 页面/1 图/链接/策略/两包记录/预览边界 |
| `tools/release/test_check_website.py` / `test_website_shot_slots.py` | **8/8 OK / 1/1 OK** |
| `website/official/tests/release-entry-boundary-browser.test.cjs`（Edge/Playwright 实际渲染） | **4/4 pass**（390 JS=true、1280 JS=true、390 JS=false 及父测试） |
| `design-tokens/monochrome.test.mjs` | **3/3 pass**：普通黑白灰精确角色、Pro 仅暖金、旧彩色/蓝色不能回灌 Web、系统控件显式主题 |
| `design-tokens/consumption.test.mjs`（修 Windows `new URL().pathname` 拼出 `F:\F:\...` 的测试路径错误后） | **10/10 pass**：令牌生成确定、Web/Windows 角色一致、Android/Apple 生成值消费 |
| `server/assistbridge/tests/host-receipt-install.test.cjs` | **4/4 pass**（本轮完整环境可起子进程，不再 EPERM 被拦） |
| `windows/test/` 安装/更新/回滚/重连/许可证/主题/权限 15 个旧套件 | **15/15 PASS**：installer 4 件、update 6 件（含签名负例与 200/201/244 链）、rc04 reconnect、license、lea-firstinstall、theme-catalog、permission-policy |
| `server/ext/test-account-selfservice.js` | **PASS 120/120**：改密、找回、撤权、注销/取消等账户自助逻辑 |
| `server/ext/test-pro-chain.js` | **16 PASS**：Pro 绑定、到期降级、续期恢复、移动/PC 名额与不限名额 |
| `server/ext/test-theme-entitlement-matrix.js` | **PASS 48/48**：普通/Pro/到期/重启/换号主题权益矩阵 |
| `server/ext/test-permission-settings.js` | **all pass**：默认开放权限设置 |
| `scripts/gates/run-all-gates.mjs`（5 门禁） | **ALL 5 GATES PASSED**：secrets/email violations 0、blue violations 0、placeholder/link violations 0、broken links 0；MC 门禁仍只是台账 PASS，不等于 MC 清零 |
| `tools/release/site_shot_slots.py` `check_public_slots` | 0 个公开 data-slot，PASS |
| `tools/release/test_website_shot_slots.py`（人为塞回图位应拒绝） | OK |

### 宿主真实 Win32 执行与独立回执（非 fake performer）

- `tools/qfr-host-touch/real-win32-probe.cjs` 实际启动 `powershell.exe` + `QfHostTouch.ps1`，`move {dx:2,dy:0}` 与 `move {dx:-2,dy:0}` 均 `applied:true`，往返 772ms，光标复原（`real-win32-move-probe.log`）。
- `real-win32-receipt-probe.cjs` 用一个临时、非生产的 P-256 测试密钥，对真实 Win32 `tap/down/up/leftDown/leftUp/dclick/doubleClick/rclick/rightClick/wheel` 逐个执行并验签：10 项均 `status:"applied"`、`verified:true`、签名字节 64；其中旧名 `leftDown/leftUp/doubleClick/rightClick` 确实经别名映射成同一套 Win32 动作。
- 同时用一次性 WinForms 观察窗口记录系统投递的真实鼠标事件（`real-win32-window-events.jsonl`）：Left down/up 7 对（tap 1 + down/up 1 + leftDown/up 1 + dclick 2 + doubleClick 2）、Right down/up 2 对（rclick 1 + rightClick 1）、wheel delta=-120。证明不是“只回了 applied”的空适配器。
- 仍未做到的：真实键盘注入、隐私锁/静音物理回读、生产密钥与生产宿主回执。以上测试只用临时测试密钥和本地测试窗口。

### 现网公开面只读漂移采样（不是部署/批准完成）

- 从 `https://qfremote.top/` 实际 HTTPS GET 了 7 个公开页面与 `https://app.qfremote.top/release.json`，只读、不登录、不写生产。采样结果在 `evidence/formal-acceptance-20261227/public-production-drift-check.json`。
- 发布清单仍为 **2.4.4**；线上 exe SHA-256 `e1a55075…1229`、apk SHA-256 `6fe31de2…f651`、大小/URL 与仓库 `server/meshcentral/public/release.json` **全部一致**。
- 公开页面 7/7 与当前仓库候选不同：线上仍是旧版公开页面（含旧版 17 图位/旧 Apple 口径），仓库已按站长新口径改但**尚未部署**。因此不能写“现网已对齐”；现行线上仍 2.4.4，3.0 候选未上线。
- 本机没有 `~/workspace/qfremote/tokyo-ssh.sh`，无东京主机只读 SSH 通道，无法取 `/opt`、`/etc` 私有文件的 33/295 指纹或做生产部署/批准；只完成了上述公开面证据。

双通道最终行为：有效 Pro 未选通道 → 409 `CHANNEL_CHOICE_REQUIRED` + `ask=true`；带 `{channel:"video"}` 才开快速通道；带 `{channel:"snapshot"}` 返回快照且 `fastOpened` 不得为真；普通 / Pro 过期 / 已撤销均从已验签 claim 直接快照并带 `NOT_PRO` / `PRO_EXPIRED` / `PRO_REVOKED`，不询问、不默认开视频；请求头/正文 `proActive` 不参与裁决。旧 `transport:"frames"/"snapshot"` 作为显式选择保留兼容。

## 四、诚实的未完成项（不能写 8/8）

- 没有连接 Android 真机（`adb devices` 为空），因此“同版包真机矩阵、旧包覆盖升级”没有真机实测；本轮只完成 **同提交正式固定签名 APK 出包并验签**。
- Windows 正式签名安装器仍需可信出包证书；Windows unsigned CI 当前仍被 prebuild 的旧伴随件退役标记扫描拒绝（需要获批的重建件/公钥与替换流程，不能靠改门禁或伪造哈希清零）。本轮没有削弱这些门禁，也没有改 44 项防护/许可冻结内容。
- 陌生人四端全链路、真实宿主键盘/锁/静音回执（鼠标 Win32 已另有上节真实探针）、反馈真实 Gmail/Inbox 收件、注销 15 天真实时钟与登录取消、东京私有面漂移对账/部署批准（公开面只读采样见上节，7/7 公开页不一致），缺真实账号/生产只读运维权限/受控时间窗口，未冒报通过。
- 483 条逐条接线判定与“MC 全面清零”仍未完成；本轮没有把旧测试/静态 grep 当作真机验收。
- 502/503 现场其它来源（真实 Tokyo 日志）未取得；本轮修掉的是已复现的屏幕几何变化导致旧图重标/底部 96px 缺失及由此引发的 stale 路径，没有放宽 stale/窄条校验。

下一步必须由有权限的一方提供：真机与旧版签名安装包、Windows 可信签名与获批重建伴随件、生产只读对账/部署授权、受控真实账号与邮件到达核验。未取得这些原件前，3.0 不能签成正式 8/8。
