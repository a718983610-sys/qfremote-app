# QFRemote 3.0 四端候选包构建与安装说明（已核实路径版）

> **重要声明**：本文档覆盖的全部产物均为 **CI 构建候选包 / 未签名验证包**，不是正式发布版，不代表已通过真机实测或普通用户验收。

## 1. Windows 端（未签名候选安装器）
- **仓库打包脚本**：
  - 打包清单与压缩：`windows/tools/gen_file_manifest.py` + `7z a -t7z -ms=off -mf=BCJ -m0=LZMA2:d=1m /tmp/app.7z .`（非固实、BCJ、LZMA2、字典 2^20 = 1MB）
  - 安装器驱动：`windows/tools/build-installer.sh`（`makensis -X"Target amd64-unicode"`，全套 x64 插件，固定校验 `nsis-resources-3.4.1.7z` 内 `x64-unicode/nsis7z.dll` SHA-256）
  - 画像门禁：`windows/tools/release-gate.js` 与 `tools/win-package-check/check_win_package.py`
- **候选产物文件名**：`QFRemote-Setup-v3.0.0.exe`（内层 `QFRSetupAdmin.exe`），均为 **未签名候选包**。
- **说明**：当前仓库内预编译伴随程序 `windows/lea/QFRLEA.exe`、`windows/privacy-lock/app/QFLockService.exe`、`windows/privacy-lock/app/qf-lockctl.exe` 仍含旧内核标记（`meshagent` / `control.ashx`），QFCore 候选检查 `check_qfcore_source_inputs.py` 会将其拦停；未签名 CI 构建仅用于打包画像验证，不等同于正式可分发安装包。

## 2. Android 端（未签名编译候选 APK）
- **仓库组装与构建脚本**：`tools/qfr-cohort/stage-android-product.sh` + `.github/workflows/android-compile-only.yml`（执行 `:app:assembleUnsigned`）
- **装配变量来源**：正式装配参数（`QFR_NATIVE_GATEWAY`、`QFR_NATIVE_AUTHORITY`、`QFR_NATIVE_DEPLOYMENT` 等）从仓库 Variables 读取；Variables 未配置时仅作未签名编译验证，**绝不冒充正式包**。
- **候选产物文件名**：`android-qfcore-stage/build/app/outputs/apk/unsigned/*.apk`（上传为未签名候选 APK + `SHA256SUMS.txt`）。

## 3. Apple 端（未签名 IPA / 模拟器候选包）
- **仓库构建工作流**：`.github/workflows/bot-ci-apple-unsigned.yml`（基于 `macos` runner + `xcodebuild` 无签名构建）
- **候选产物文件名**：
  - 模拟器包：`QFRemote-Apple-3.0.0-iphonesimulator.app.zip`
  - 未签名真机归档候选：`QFRemote-Apple-3.0.0-unsigned.ipa`（无 Apple 签名，不可直接上架或免签安装到普通用户真机）

## 4. Web 端与独立服务端（候选包）
- **构建脚本**：
  - Web 只读候选包：`tools/qfr-cohort/build-readonly-web-zip.py` -> `QFRemote-Web-3.0.0-readonly-lab.zip`
  - 官网静态候选包：`website/official/` -> `QFRemote-Website-3.0.0-candidate.zip`
  - 3.0 独立服务端候选包：`server/product-session/pack-standalone.sh` -> `QFRemote-Server-3.0.0-independent.zip`
