# ASSEMBLY-NOTE — 安卓 SDK 路线自决＋安装小包

## 选包理由

- 总包下一批 A1，范围收窄为一小包：只做路线自决＋SDK 三件安装验证，不含 APK 构建（下一小包）。不撞 MG-09（D1，Codex 在做）、R3、D01／P30B 线、B3（老蒋）。
- 原 SDK 路线裁决包已发 GPT 但裁决未到、检查任务已停；按站长 2026-12-11 新口径改 Codex 自决，不再等 GPT。本包任务书已写死自决，附件 04 原裁决任务书只作背景。
- 基底写死 `origin/3.0 @ d0a08ed`，新分支 `ci/android-sdk-route`；仓库直做（路线决定＋环境状态＋验证日志提交进分支），提交＋push；ZIP 交付只作推不上去时的 fallback。复用云工作区已装 Flutter／Temurin 环境，绝不重装。

## 附件来源

- 01～03 号件取自 `~/workspace/qfremote/codex-android-build-20261210/android-sdk-route-gpt/` 内同名原件（第三次交付 REPORT、SOURCE-DIFF、MANIFEST）。
- 04 号件取自同目录 `00-TASK.md` 原件（原 SDK 路线裁决任务书，仅作背景；其登记号与本包不同）。
- 05 号件取自 `~/workspace/qfremote/codex-android-build-20261210/flutter-route-gpt/gpt-flutter-route-ruling-20261211.md` 原件。
- 全部附件逐件与原件比对 SHA，一致；原件未改。

## 验真

- 任务书首行“深度思考一下。”、末行“任务书结束。”；登记号全包只出现一次（仅 00-TASK.md 内）。
- 清单自验 6/6 在位，0 FAIL（见 MANIFEST.md）。
- 外层 ZIP 身份（字节／SHA）不写进包内，按 B3 先例只登记在包外（父线交卷报告）。
