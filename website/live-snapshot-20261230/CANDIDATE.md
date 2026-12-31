# 官网真源入仓候选（2026-12-30 终检版）

- 基线：live-snapshot-20261228（71 件官网资产）+ 2026-12-30 已部署三补丁：
  index.html（channels 5 入口，e83ecddb…）、sitemap.xml（8 条，a422e21e…）、
  pricing/index.html（永久档已下架，3fede06c…）。三件哈希与东京现网逐字节一致。
- 现网独有 16 件残留不入仓：assets/app.js、7 个 persona zip、4 个 product.json.bak-*、
  read_pet_memory.py、verify_v41.py、dafeiyu zip 等（清单见 WEBSITE-NEXT.md）。
- 口径：正式版 2.4.4；3.0 尚未开放下载、未标正式版（W-125）；Apple 敬请期待（3.0.1）。
- 入仓建议：落 candidate/integrate-20261230 后续分支 website/live-snapshot-20261230/，
  随 3.0 合 main，不单独塞 main；路线未定前不整站部署覆盖现网。
- 校验：SHA256SUMS.txt（73 行，含 README/SNAPSHOT/CANDIDATE 文档，清单本身除外）；
  下载同版锁定 check-download-lock.py 全 PASS。
