# 安装直接能用：文件级缺口（第八批）

口径：一个安装包，登录后自动绑定本机并上线，另一端点一次就能远控。多一步（另装助手、手填设备码、再点绑定、等人工放行）算没过。3.0 安装包尚未发布。现网 2.4.4 不会在登录后自动绑定本机。这里没有真机验收。

## Windows

现有路径不是自动绑机。

- `windows/main.js` 的 `runLicenseGateCheck()`：会话建立后先 `reportDevice()`，再按许可裁决拦。这是上报设备码，不是登录即上线。
- `windows/device-code.js`：本机设备码生成后用于上报和绑定。3.0 口径不允许把手填设备码当成步骤。这段代码还在。
- `windows/autologin.js` 的 `planChatDevice()`：没有壳路径副本时走 `device-enroll`，还要再登记一次。
- `windows/license.js`：`POST /license/api/device-report` 是会话后的另一步。
- 伴随 PE（`windows/lea/QFRLEA.exe`、`windows/privacy-lock/app/`）仍是旧内核，Windows CI 预期为 BLOCKED_PREBUILD。这不是“不装助手”的通过。

缺口：没有一条 Windows 登录成功回调在不报设备码、不进人审、不再 enroll 的情况下把本机标成已授权在线。没补上之前，安装直接能用判红。

## Android

- 普通入口 `android-app/lib/main_qfcore.dart` 的 `runQfrProduct()`：没有编译期 `QfrNativeComposition` 就进 `ProductSessionUnavailable`。登录自动绑机的页面不会出现。
- 产品页 `android-app/lib/ui/product_native_page.dart` 已在打开和关闭当前这一台时调用 `admitSession`。`_localViewCap` 是 1，超限只关掉被点名的那一个旧视图。页面仍是一张画面。这不是多台真机，也不是登录后自动绑机。
- 正式六值 `QFR_NATIVE_GATEWAY`、`QFR_NATIVE_AUTHORITY`、`QFR_NATIVE_DEPLOYMENT`、`QFR_NATIVE_WEB_ASSET_SHA256`、`QFR_NATIVE_MARKER_SHA256`、`QFR_NATIVE_ISSUER_PUBLIC_KEY_SPKI` 未由父线写入。占位不能当成正式装配。
- 正式六值 `QFR_NATIVE_GATEWAY`、`QFR_NATIVE_AUTHORITY`、`QFR_NATIVE_DEPLOYMENT`、`QFR_NATIVE_WEB_ASSET_SHA256`、`QFR_NATIVE_MARKER_SHA256`、`QFR_NATIVE_ISSUER_PUBLIC_KEY_SPKI` 未由父线写入。占位不能当成正式装配。
- 服务端 `server/product-session/native-prod-assembly.cjs` 在没有 `resolveIdentity` 时拒绝装配。`server/ext/server.js` 的原生配置未在本分支打开。

缺口：普通入口、六值、身份绑定三段都没接上。不能写成登录后已经自动上线。

## 负测

下载页 Windows / Android 卡片必须写明“现网 2.4.4 不会在登录后自动绑定本机”，并且 3.0 目标标成尚未发布。卡片里再出现“登录后自动绑定”当作 2.4.4 已有能力，测试应失败。
