# Live snapshot 2026-12-28 — 保全快照，非部署源

- 来源：东京 `/srv/qfremote-website/` 只读整包取回（round4，2026-12-29 00:39–00:42 CST），公网 12 处逐字节对账一致；round5 于 2026-12-29 01:00–01:03 CST 公开复读八页文本，口径与快照一致。
- 内容：71 件（6,543,519 B）：8 页（index/features/download/pricing/3.0/help/changelog/channels）+ assets 58 件 + product.json/sitemap.xml/robots.txt/favicon.ico/README.md。逐件 SHA-256 见 `SHA256SUMS.txt`（71 行，`sha256sum -c` 全 OK）。
- 排除 1 件：`assets/app.js`（151,446 B，SHA-256 `640d15516e3882a6a2861cecde41da6a0ce9ad549ba71e5c10364eae1de559bc`）——八页均未引用、疑似控制台残留，不入快照、不当官网资产部署；原件仍在 round4 取回存档。
- 状态口径（快照时点）：正式版 2.4.4；3.0/API/Pro/轻量被控端/iPhone 均为规划/尚未开放；下载仍 2.4.4 两包。
- 用途：回滚与比对保全。禁止直接部署本目录覆盖现网；部署源候选是 `website/official/`（与本快照 7/7 七页不同字节，切换须先选路线）。
- 已知缺口：/channels/ 未入七页导航（引用 0）且不在 sitemap（7 条 URL）；缓存标记为语义型旧标记（见 round5 报告），快照原样保留不改。
