# MC 分发面和 2.4.4 切流归档（第九批，只列清单，不执行）

分发面扫描以 `tests/bot-qf30-mc-surface.test.mjs` 为准：`runMeshCentralGate()` 的 `unexpectedHits` 必须是 0。台账里的旧伴随 PE 命中单独算，不并进这一个 0。

同仓网页、产品会话和 webapp 里出现的 “2.4.4” 是现网版本字样，不是 Mesh 命中。测试要求这些文件路径不和台账条目混成同一条。

## 父线切流时要归档的东西

还没切。下面只是清单。

1. 现网 2.4.4 的 Windows 与 Android 安装包文件名、大小、SHA-256。从下载页抄，不在这里重写哈希。
2. `tools/win-package-check/b2-companions-sha256.json`。现在是 `PENDING_PARENT_B2`，12 条都是 `TBD_PARENT_B2_SHA256`。父线写入真实 SHA 并把 status 改成 `APPROVED_PARENT_B2` 之前，注入保持红灯。
3. `scripts/gates/known-residue-ledger.json` 里的伴随 PE。清掉旧内核后再从台账删条目。没清就留着。
4. 官网下载页、帮助页、更新日志里的 2.4.4 句子。切到 3.0 之后改成 3.0，不能提前改。
5. `server/friends/friends.html` 不在本清单的修改范围内。

Windows 同一提交的 CI 预期仍是 BLOCKED_PREBUILD，不是绿。
