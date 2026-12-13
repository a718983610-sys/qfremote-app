# 分支保护补强（仓内能做部分，2026-12-13）

仓内已补：`.github/CODEOWNERS`、PR 模板、release-check 对 main 的 PR 也触发。
仓内做不了、须站长在 GitHub 仓库 Settings → Branches 里开启（本线未推送、未改设置）：
对 `main` 与 `3.0` 分别加规则：Require a pull request before merging；
Require approvals（≥1）＋ Require review from Code Owners；
Require status checks：`candidate-matrix`（及 windows/android/apple/web_server/contract/website/version）；
Require branches to be up to date；Block force pushes；Restrict deletions；
Do not allow bypassing（管理员同样受限，如需例外由站长定）。
