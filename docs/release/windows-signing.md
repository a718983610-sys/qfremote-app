# Windows 签名（手动 + 受保护环境）

2026-12-13 按独立复核建议定版：正式私钥**不录仓库级 Secrets**。

## 结构

- `windows-winpkg-build.yml`：推送 CI，只出未签名包，不引用任何签名 Secret，
  任何分支推送都触发不了签名。
- `windows-sign-release.yml`：仅手动触发（workflow_dispatch），两个模式：
  - `temporary-test`：跑时在 runner 内生成一次性临时自签名证书
    （CN=QFRemote-TEST-DO-NOT-RELEASE），验通三层签名
    （payload `QFRemote.exe` → 内层 `QFRSetupAdmin.exe` → 外层安装包），
    不涉及任何 Secret，产物 exe 不上传，只留文本证据。
  - `formal-release`：仅允许从 `main` / `3.0` 手动触发，绑定受保护环境
    `production`（已配必需审核人 + 仅 main/3.0 分支策略）。人工批准部署后
    才取得到环境 Secret 签名，签后安装包作为 artifact 上传。
- 三层签名步骤共用 `.github/actions/windows-signed-build`，每层签后
  `osslsigncode verify -CAfile <签名者证书>`（自签名链不受系统信任，
  以签名者证书为锚验完整性），失败即红；RFC3161 时间戳。
- 打包画像检查（win-package-check）只在未签名推送 CI 跑：签名后的
  NSIS overlay 会让 7z 清单出现重复 Path 字段、检查器无法解析
  （2026-12-13 临时证书实测）。签名任务的门是 release-gate
  （在全签产物上跑）+ 三层 verify。

## 站长录入正式证书（验通临时模式之后）

1. GitHub 仓库 Settings → Environments → `production` → Environment secrets。
2. 新建两个**环境** Secret（不是仓库级）：
   - `WIN_SIGN_CERT_PFX_B64`：正式 PFX 文件的 base64
   - `WIN_SIGN_CERT_PASSWORD`：PFX 密码
3. 若仓库级 Secrets 里已录过同名项，删除之，只留环境级。
4. 发版时：Actions → Windows signing (manual, protected) → Run workflow，
   分支选 `main` 或 `3.0`，mode 选 `formal-release`，然后在部署审批里批准。

证书与密码不进聊天、不进仓库、不进任何包。
