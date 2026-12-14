# QFRemote 3.0｜Grok 交接包

这是待复核候选，不是发版通过。没有合并 `ci/parent-integration10-20261213`，没有改 `main`，没有部署，没有签名，没有改现行门禁，没有使用真实账号或生产数据。

冻结头在本轮结束时仍是 `52633454c9e09fa5141311cab86468a7274a172e`。`main` 仍是 `23340c3f34c8a2a5728521ae3a5accc90191b64b`。仓库里没有名为《工程接续手册》的文件。《专项任务书》只在 QA 文档里被引用，原件不在这棵冻结树中。

## 候选

只产生了两个代码候选。没有改代码的项没有造提交。

| 候选 | SHA | 父提交 | 树 | 差分 SHA-256 | bundle SHA-256 |
| --- | --- | --- | --- | --- | --- |
| `cursor/quality-5s-boundary-bce0` | `1dfffac11687dd8e1a960d299b7e474520adf8d0` | `52633454c9e09fa5141311cab86468a7274a172e` | `3f11770b6a00308baa42fe2ae63daa7a6968e335` | `3d741ffc3dc92fe63ca63f97b8f39fe6479baee0dd4f63c3c16f8e1e04b24248` | `74ddba461eb4970f19cfc1181c56bec0bbdc2100f92d0e56b6abde003a931994` |
| `cursor/windows-narrow-browser-sim-bce0` | `be47402adf99d9ef5933093353d323ed0a1b7e1e` | `52633454c9e09fa5141311cab86468a7274a172e` | `a15efd4eed1d39f7ca75e5889073881bce0305d4` | `7ccd286ed7f18d0b22134d518a7ec2310314418597eec1397319e9d1a99d3564` | `6b16f2d45a1f1e287ca0abe5b00f1642c6964994a5bc42f06bfcb0c5877f33e3` |

两个 bundle 都以冻结头为前置。`git bundle verify` 均为 okay。分支已推送。本包不打开拉取请求。

## 接包

- `69ac4c86` 已在 `candidate/3.0-trial-copy-asset-hash`。本轮不重跑。
- `1b76dd6` 原包已导入。父提交是冻结头，bundle SHA-256 `312b93ae2d9d3042de3367b734d15e136d28b9b1cefbb714d3584caddab59206`。没有推送。
- `2a95aad` 仍缺 `3.0-web-a11y-unique.bundle`，SHA-256 `be7054c15d4a1a50e65d699fcd81fcc28c6ceff423233485c748dad6fdc197fd`。可见代理里没有这份导出。没有用相近提交顶替。
- `ec285528` 已在远端，本轮不改写、不合入。

## 各项

明细表是同目录的 `evidence-index.tsv`。原始输出在 `logs/*.txt`，窄窗截图在 `shots/`。下面只写结论和不能被表代替的事实。

1. 网页三候选合成：BLOCKED。缺无障碍原包，所以没有合并，也没有重算资产名。
2. 画质：PASS。修前，健康样本在 0/5/10/15/20 秒，请求正好落在 20 秒可以升档；晚 1 毫秒变成 `NO_HEALTH_WINDOW`，并且没有待回执。修后，晚 1 毫秒可以升档，`encoderApplied` 仍是 null。19,999 毫秒、只有 4 个样本、最后样本 7,501 毫秒、坏样本、断采和时钟回退仍然拒绝，拒绝时没有待回执。7,500 毫秒边界允许，7,501 毫秒不允许。20 秒、最少 5 个样本、7.5 秒都没有放宽。这是策略窗口，不是编码器已经生效。
3. 同 SHA 验收：原跑 FAIL。重跑作业成功，但两边都没有界面断言，截图像素未核验，所以不记设备 PASS。见下一节。本地 Windows 收据合成负例 7 项通过，这不是验收签名。
4. 宿主三项：PASS，仅限离线证据边界。编码器回执保持 `encoderApplied: null`。键鼠锁在第一条 cmd 87 之前是 null，未知状态不放行。会话里的锁定和静音控件是禁用的，状态文案是「当前客户端未接入」，不把本地存的偏好当成宿主已改变。没有真机回执。
5. Windows 窄窗：浏览器模拟 PASS。900 像素主窗在重连、失败、已停三态下文字可辨；只有重连显示可点的「取消」；置顶、全屏、最大化可点。640 像素独立窗没有这三态，它显示自己的「连接中 / 连接失败 / 连接已断开」，最小化、最大化和断开可点。Enter 会把既有溢出项交给原生菜单，焦点留在「更多」。Escape 关闭该原生菜单并交还焦点：NOT_RUN，因为菜单不在页面里。对照提交 `824594a` 不在仓库，所以没有改菜单。截图都是 Chrome headless，不是 Electron 实窗。
6. Android 抽屉：NOT_RUN。`fe41f6e` 不在仓库，本机没有 Flutter，也没有手机。源码里，软键盘回调存在时，关闭抽屉不会把焦点还给工具球；关闭、遮罩、Esc 和抽屉仍打开时的系统返回不会顺手调用收起键盘。抽屉已经关上之后，再按一次系统返回才会收起键盘。这是阅读结果，不是 Widget 结果。
7. iPhone / iPad：NOT_RUN。本机没有 Xcode 和设备。iPad 源码在没有详情时显示全部列，有详情时只显示详情列；这不能用来断言返回失败。没有用截图代签 VoiceOver。
8. 权限与状态：NOT_RUN。没有新的离线失败证据，所以没有改价格、名额、邀请或会员合同，也没有把已经对过的付费、积分、冻结、收回和到期再走一遍。
9. 版本、品牌、下载：版本与品牌 PASS。`version.json` 是 `3.0.0`，并写明线上 `release.json` 在翻牌前仍是 `2.4.4`。仓库里的 `server/meshcentral/public/release.json` 仍是 2.4.4。两个候选没有改图标，也没有把测试截图写成实拍。2.3.1 下载回退：BLOCKED。全库没有 `QFRemote-Setup-v2.3.1`。这条线不在本仓库，所以没有写补丁，也没有混进 3.0。

## 同 SHA 证据

原跑 [49274949806](https://github.com/a718983610-sys/qfremote-app/actions/runs/49274949806)，Candidate verification，push，run number 63，attempt 1，头 `52633454`，结论 failure。

| 作业 | 编号 | 结论 |
| --- | --- | --- |
| web_server | 151602565784 | success |
| website | 151602566113 | success |
| windows | 151602566174 | failure。失败步是外部钉住的验收证据门，步骤写明不执行安装包 |
| version | 151602566231 | success |
| android / unsigned | 151602566461 | success |
| contract / check | 151602566567 | success |
| apple / p0-build | 151602566616 | failure。失败步是 Isolated simulator launch smoke。制品 `apple-p0-logs-49274949806-1` 已上传 |
| candidate-matrix | 151614490795 | failure |

iPhone 17 Pro，iOS 26.2 模拟器：第一次设备 `AD54B4A4-1DA5-4A6E-9046-C4506DFA7559`，启动超时约 150.904 秒，无 PID。第二次新设备 `F0F19251-A4B9-451C-A7E8-E0098233611D`，启动超时约 150.068 秒，无 PID。这是超时，不是黑屏结论。

iPad Pro 13-inch (M5)，同一模拟器运行时，设备 `5E16571E-2A89-4AE3-B9BE-177879F4FA77`，启动字符串含 PID 27070，截图文件名 `iPad-launch.png`。日志写明没有界面断言。截图像素本次没有下载核验。缺的是可核验截图和界面断言，不能写成黑屏或 PASS。这是模拟器，不是真机。

重跑 [49354265577](https://github.com/a718983610-sys/qfremote-app/actions/runs/49354265577)，Apple P0 unsigned build，workflow_dispatch，run number 17，同一 SHA、同一分支。作业 `p0-build` `151883700078` 于 2026-12-14T18:26:32Z 完成，结论 success。启动冒烟这一步也是 success。本轮没有再触发。

iPhone 17 Pro，同一 iOS 26.2 模拟器，设备 `AD54B4A4-1DA5-4A6E-9046-C4506DFA7559`，一次完成。启动字符串 `top.qfremote.apple.p0: 10807`，截图文件名 `iPhone-launch.png`。日志写明没有界面断言。

iPad Pro 13-inch (M5)，同一模拟器运行时。第一次仍是设备 `5E16571E-2A89-4AE3-B9BE-177879F4FA77`，启动超时 150.119 秒，无 PID。第二次新设备 `5BB8D61A-C8D9-44CE-98C7-1D8F380788DF`，启动字符串 `top.qfremote.apple.p0: 21048`，截图文件名 `iPad-launch.png`，`recoveredAfterLaunchTimeout` 为 true。日志同样写明没有界面断言。

制品 `apple-p0-logs-49354265577-1` 已上传。截图像素没有下载核验。作业成功只表示启动命令完成并且生成了 PNG 文件，不能写成界面 PASS，也不能写成黑屏。这仍是模拟器，不是真机。

同一次分支通知里失败的 `candidate-matrix`、`apple / p0-build`、`windows` 是原跑 49274949806 的三项，不是这次 workflow_dispatch。

Windows 同 SHA 要分开看：

- [49274949468](https://github.com/a718983610-sys/qfremote-app/actions/runs/49274949468) 是集成测试，success。不是安装，不是跨账号 UAC，不是回滚。
- [49274949606](https://github.com/a718983610-sys/qfremote-app/actions/runs/49274949606) 是安装包构建和包配置检查，success。构建成功不是实机安装。
- `release-check.yml` 里的 `QFR_WINDOWS_ACCEPTANCE_JSON` 只喂给 `windows_receipt_gate.py`。原跑这一步失败。本轮只跑了已有合成负例，没有写这个变量。

## 需 Muse 或站长提供

- 同一 SHA 的 Windows 实机安装、跨账号 UAC 和回滚。现有成功只覆盖测试套件和安装包构建。
- 真实宿主回执：编码器读回、键鼠锁、会话静音。离线边界不能代替设备状态改变。
- 四端真机 32 格。本机没有 iPhone、iPad、Android 手机，也没有 Electron 实窗。
- 原包 `3.0-web-a11y-unique.bundle`，SHA-256 `be7054c15d4a1a50e65d699fcd81fcc28c6ceff423233485c748dad6fdc197fd`。
- 对照提交 `824594a` 和 `fe41f6e`。两边都不在这个仓库。
- Apple 重跑 49354265577 的可核验截图像素和界面断言。日志已经读过，两边都写明没有界面断言。
- 线上 2.4.4 在 `product.json` 失败时退回 2.3.1 安装包的代码位置。它不在本仓库。
- iPhone / iPad 的 Xcode 或真机，以及 Android Widget 运行环境。没有这些，第 6、7 项保持 NOT_RUN。
