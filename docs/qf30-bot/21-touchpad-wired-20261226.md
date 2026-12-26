# 16:54 触控板令：页面接线、真实 Win32 宿主执行器、安卓全量测试真修（2026-12-26）

分支 `bot/qfr30-formal-acceptance-20261225`。本轮把触控板从“协议/纯逻辑”接到
网页端 + 安卓端页面，并补 Windows 宿主执行器；安卓 Flutter 全量测试从 1036 pass /
21 fail 修到全过。**真机测量仍缺，正式验收仍 0/8；线上仍 2.4.4，未部署、未合 main。**

## 1. 触控板模式（网页 + 安卓页面已接）

- **开关默认关闭**：直接触控/滑动滚页保持原来默认；按钮“触控板：关/开”明确显示状态。
- **整屏触控板**：开启后，单指在画面上移动即发相对 `move {dx,dy}`，起步阈值 3px，
  按灵敏度（网页 range / 安卓 Slider，0.25–3.0，默认 1.0）缩放；单飞 `padPump` /
  `_padPump` 只用 latest-wins 累积，上一宿主回执未回时不会把 move 丢掉。
- **点击/双击/长按**：轻点延迟 320ms（若 320ms 内有第二下同点触则只发 `dclick`），
  长按 450ms 不动发 `rclick`。第二下按下会取消第一下的延迟 tap 定时器，避免长按/拖拽
  时弹出多余 click；移动/长按/拖拽会清掉 lastTap。
- **双指**：双指平均位移 ≥3px 后发相对 `wheel {delta,dx}`（上下 delta、左右 dx，整数，
  ±1200 上限），不发 move/click；双指轻点 ≤300ms 发 `rclick`。
- **拖拽**：显式“拖拽：关/开”待命按钮（一次只读）；开启待命后下一次单指按下立即发
  `down`，拖动发 `move`，抬起发 `up` 并自动结束待命。切模式、权限失效、cancel、
  widget dispose 会补 `up`，不会一直按着。**不使用双击拖拽**，避免和双击开应用冲突。
- **互斥与恢复**：触控板模式下直接 touch/scroll 分支与 GestureDetector 的
  tap/double/long 回调禁用，Listener 走 pad 分支；切回直接模式清状态。网页把模式/
  灵敏度保存在 localStorage（`qfTouchpadPrefs.v1`）；安卓用 shared_preferences
  （`qf.touchpad.mode` / `qf.touchpad.sensitivity`），重连重建 State 后恢复模式/灵敏度，
  拖拽待命不持久化（安全）。权限失效会释放按下键并回直接模式。
- **Pro/普通**：触控板走 `touch5-session.cjs` 的 private touch 通道，不绑定 fast lane；
  Pro 和普通快照走同一输入契约，普通不降速、不越权；fast 的 403/长流修复不因本功能改变。

### 1.1 相对动作（不是拿直接触控的绝对坐标假装）

`touch5-session.cjs` scopes/payload 校验已含：
`move {dx,dy}`（整数、±2000、非零）、`down {}`、`up {}`、`click {}`、`dclick {}`、
`rclick {}`、`wheel {delta,dx}`（整数、±1200、非零）。原有
`tap/double/right/scroll`（归一化 x/y）语义完全保留，直接触控不受影响。
Web `qfTouchClient` scopes、Dart `QfrTouchAction`（click/dclick/rclick/wheel/move/down/up）
同步；纯 `touchpad-gestures.cjs` 也改为输出 click/dclick/rclick/wheel（不再假装绝对 tap）。

## 2. 真实 Win32 宿主注入 / 签名回执

- `tools/qfr-host-touch/QfHostTouch.ps1`：常驻 PowerShell + 内嵌 C# P/Invoke
  `SetCursorPos/GetCursorPos/SendInput/GetGUIThreadInfo/GetClassName`。
  - `move`：GetCursorPos -> SetCursorPos(cur+dx,cur+dy)，**相对位移不经过指针加速**；
  - `down/up`：SendInput 左键按下/抬起；`click/dclick/rclick`：当前指针处单击/双击/右键；
  - `wheel`：SendInput `MOUSEEVENTF_WHEEL` / `MOUSEEVENTF_HWHEEL`，正负由 delta/dx；
  - 直接 `tap/double/right/scroll`：先 SetCursorPos 到归一化目标再执行（兼容原直接触控）；
  - 仅 Win32 返回成功才回 `{applied:true}`；`key/copy/paste` 本执行器不支持，返回 null，
    不伪造 applied/回执。
- `server/product-session/touch5-win32-host.cjs`：
  `createWin32TouchPerformer` 串行 IPC、超时/退出清理；`createWin32TouchHost` 用
  `createBoundTouchHost` + `createHostReceiptVerifier` 为每次真实 `applied` 签 ECDSA
  P-256 回执（签名私钥留在 Node 宿主侧，PowerShell 子进程看不到密钥/ticket）。
  `SUPPORTED` 包含 move/down/up/click/dclick/rclick/wheel/tap/double/right/scroll。
- **实跑**：Node 用真 Win32 helper 发 `move {dx:2,dy:0}` 再 `{-2,0}`，两次都
  `applied:true`，往返 767ms（`_eight/logs/round22-win32-probe.log`）；光标已复原。
  **未实跑** 真 click/dclick/rclick/wheel/down/up 的物理动作（避免在你桌面上点/滚/拖），
  仅单测证明适配器会把失败注入拒掉、成功注入的签名回执可验证（`touch5-win32-host.test.cjs` 2/2）。
- 接入点：仍按 `server/ext/server.js` 的 `touchReceiptPorts.hostInput` 注入；真实
  `sessionAuthority/hostOwnerFor/signReceipt/isAllowed` 由部署宿主提供，本轮未部署。

## 3. 安卓全量真修（Flutter 1036 pass / 21 fail -> 全过）

上一基线 run 51757258695 的 21 个失败逐类修：
- `theme_tokens_test` / `design_tokens_test` / `rework_android_test`：断言改成真正生成的
  tokens（#090909/#A2A2A2/#525252、calm 半径 10/16、dark calmSurface #1D1D1D），不再期望
  与自身另一断言矛盾的旧 hex/12px。
- `license_test` / `membership_slot_copy_test`：名额文案为“移动设备”（普通 2 台电脑+
  合计 2 台移动设备），test fixture 需 `slotsVerified:true` 才显示已核名额；桥脚本链接色
  改 #090909。共 4 条。
- `adaptive_ui_test`：设置页变高后先 `scrollUntilVisible` 到“用户协议与隐私说明”再断言。
- `ui/device_list_screen_test`：小屏 2x 下“立即同步”在视口外，先 `skipOffstage:false` 找到
  再 `ensureVisible`。
- `lint/layering_test`：`qf_native_android_bootstrap.dart` 的 Keystore `MethodChannel` 与
  `product_session_unavailable.dart` 的两个通道全部改走 `QfBridge.channel`；全 lib 只有
  `lib/services/qf_bridge.dart` 构造 MethodChannel。
- `lint/file_size_gate_test`：`lib/ui/product_native_page.dart` 1969 行已按治理流程登记到
  `android-app/docs/REFACTOR-LIST.md`（拆分方向：抽出 QfrNativeTouchSurface、再拆目录/会话
  widget）。这是既有 1493 行超限 + 本轮触控板增量；未删除/弱化门禁。
- `ui/design_system_golden_test` 8 张全部 94%–100% diff：旧 golden 背景是 #08090A 旧主题；
  用临时 CI workflow 在 Ubuntu Flutter 3.47.8 上 `flutter test --update-goldens` 重新生成
  当前 calm 主题 golden，下载提交后已删除临时 workflow。
- 新加 `RecordingTouchPort` widget 测试：触控板开关打开后单指 move dx=20 到达 gate，单点
  等待双击窗口后发 click。

**CI 验证**：
- run 51914648848（head `47177d5a…`）完整成功：flutter analyze `No issues found!`；
  `🎉 1057 tests passed.`（此前 1036 pass/21 fail）；debug APK 构建+验包+上传成功，
  artifact `QFRemote-v3.0.0-dev-47177d5-apk` 87,051,759 bytes（**debug/dev，不是正式签名包**）。
- run 51941790193（head `0ba93132…`，含新触控板 widget 测试与 tap 防抖）完整成功：
  analyze `No issues found!`，**`🎉 1058 tests passed.`**，debug APK `QFRemote-v3.0.0-dev-0ba9313-apk`
  87,053,569 bytes 构建上传成功。
- **不要**把 dev APK、debug 签名、CI 绿当正式 0/8 通过。

- 最终 run `51943157512`（head `476ef1be`，触控板偏好持久化）：完整成功，analyze
  `No issues found!`，**`🎉 1058 tests passed.`**，debug APK `QFRemote-v3.0.0-dev-476ef1b-apk`
  87,053,434 bytes 上传成功。

## 4. 本地测试（Node）

- `tests/qf-touch-scroll-dx.test.cjs`、`tests/qf-touchpad-settings.test.cjs`、
  `tests/qf-touchpad-gestures.test.cjs`、`server/product-session/touch5-session.test.cjs`、
  `server/product-session/touch5-host.test.cjs`、`server/product-session/touch5-win32-host.test.cjs`
  合计 **18 tests / 18 pass / 0 fail**（最新含 click/dclick/rclick/wheel 校验）。
- Web 资产 hash bump 到 `app-344c6757.js`，`ASSETS.json`/`index.html` 同步、旧文件已删；
  `node --check` 通过。Web/Android 的触控板停用/恢复/拖拽按键释放逻辑在源码审阅层完成。

## 5. 仍缺（真机单列，不冒报）

- **真机**：手机网页端（真实手机浏览器）+ Android 真机的慢/快/小/大幅滑动位移误差、
  事件率、首帧/端到端延迟、点击/双击/长按/双指滚/双指轻点右键/拖拽逐项物理实测——全部
  **NOT_RUN**；`adb devices` 无设备（最后核在 12-25）。
- **宿主**：真 click/dclick/rclick/wheel/down/up 的物理动作实测（只实跑 move），以及真实
  `sessionAuthority/hostOwnerFor/hostInput` 生产装配；`server/ext/server.js` 的 touchReceiptPorts
  仍由部署方注入。真实 touch5 ECDSA receipt 的端到端真机链未跑。
- **触控板功能验收**：没有正式真机/评审通过，不能把 1057/1058 测试或本地 move 探针写成
  触控板验收通过。全量正式仍 0/8。
