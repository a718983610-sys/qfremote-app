# QFRemote 3.0 最终交付评估报告（2026-12-22）

- **工作分支**：`bot/qf30-20261222`
- **基线分支**：`origin/codex/qf30-integrated-candidate`（`54696a9c`）；线上 2.4.4 基线为 `origin/main`（`23340c3f`）
- **总体结论**：**QFRemote 3.0 尚未达到发布条件，以下八项不合格项目前全部仍为「未通过」**（本轮已在分支内完成构建实测、服务端打包脚本修错、四端只构建 CI、5 个静态门禁脚本、11 项场景本地自动化测试补齐、改密与旧会话撤销代码补齐及仓库内文档，但真机、真实收件箱到信、生产接入和旧内核清零仍未闭环）。

---

## 八个不合格项逐项状态与证据

| 编号 | 考核项 | 当前状态 | 本轮实际做了什么 | 构建 / 测试 / 扫描证据 | 还缺什么才算正式通过 |
| --- | --- | --- | --- | --- | --- |
| 1 | **安卓可用包** | **未通过** | 实测本机构建并记录缺失工具链；新增只构建出包的 `bot-ci-android-unsigned.yml`（含版本校验、analyze、无签名 APK 产出与 SHA-256） | 本机缺 `flutter`/`java`/Android SDK（退出码 127/1）；CI 文件已就绪待推送触发 | 在有 Flutter 3.47.8 + JDK 17 + Android SDK 的 Runner 产出带正式装配配置的 APK，并完成 Android 真机安装、登录、绑机、远控与触控五项验收 |
| 2 | **Windows 可装安装器** | **未通过** | 实测 `windows/tools/pack-unsigned-candidate.sh`；新增 `bot-ci-windows-unsigned.yml` | 预检被拒（`BLOCKED_PREBUILD`）：`QFRLEA.exe`、`QFLockService.exe`、`qf-lockctl.exe` 仍含 `meshagent`/`control.ashx` 标记；本机缺 NSIS/Windows 打包链 | 换入已清零旧内核标记的 3 个伴随 `.exe`、带公钥重打无签名安装器，并在 Windows 真机实测全新安装（更多信息->仍要运行）、旧版升级不丢设备、卸载与回滚 |
| 3 | **正式登录绑机** | **未通过** | 本地 HTTPS 实测注册/登录/自动绑机/API 自助生成撤销/专属说明书，补齐 3.0 改密与旧会话撤销接口并通过本地测试 | `tests/bot-qf30-user-journey.test.cjs` 5/5 过；`server/ext/account-*-v3.test.cjs` 16/16 过（均为本地夹具，非真机） | 服务端正式环境联调 + 四端真机普通用户从零走通（无人工放行）；排查 `server/product-session/signed-authority-ports.test.cjs:123` 的 1 处既有失败 |
| 4 | **反馈真到信** | **未通过** | 本地 HTTPS 实测 `feedback.cjs` 未确认收件箱拒报成功、确认后返回回执；核查官网静态页未露出真实邮箱 | `tests/bot-qf30-user-journey.test.cjs` 用例 5 通过；`gate-secrets-email.mjs` 扫出 7 处非分发/旧服务邮箱命中（已脱敏） | 完成 Resend 注册、域名 DNS 记录配置、反馈中继部署，并拿到**真实收件箱到信实测证据**后再开放表单 |
| 5 | **注销接生产** | **未通过** | 本地 HTTPS 实测 15 天冷静期、登录取消、到期清理与同名同指纹重注册 | `tests/bot-qf30-user-journey.test.cjs` 用例 1-4&7-9 通过；`account-deletion-v3.test.cjs` 9/9 通过（本地夹具） | 将已实现的 12 步注销清理正式接入生产账号/设备/许可链路并完成实测 |
| 6 | **审美和 19 张实拍** | **未通过** | 编写并运行蓝色审美残留门禁与占位图门禁 | `gate-blue-aesthetic.mjs` 扫出 **25 处**蓝色色值残留（`website/official`、`server/webapp`、`windows/product-desktop.css`）；`gate-placeholders-links.mjs` 0 命中 | 清零全部 25 处蓝色色值残留；用 3.0 真机补齐官网 17 张 + 苹果 2 张新版实拍图 |
| 7 | **正本漂移** | **未通过** | 盘点全部 187 个远端分支并确认 `codex/qf30-integrated-candidate` 与 `ci/android-compile-20261221` 分叉现状（各自独立领先 22 / 496 个提交） | `git rev-list --left-right --count` 实测记录 | 推送已备好的正本漂移回收补丁，统一 3.0 单一候选正本 |
| 8 | **旧内核清零** | **未通过** | 编写并运行区分全仓与分发包的 MeshCentral 静态门禁 | `gate-meshcentral.mjs`：全仓命中 **348 处**，实际分发包仍命中 **19 处**（`android-app/lib/` 5 处、`server/webapp/` 11 处、Windows 3 个伴随 `.exe`） | 清理 `android-app/lib/`、`server/webapp/` 与 Windows 3 个伴随 `.exe` 中的全部 19 处旧内核残留并完成正式切换 |
