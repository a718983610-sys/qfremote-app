# 第六门分发官网（2027-01-01 隔离核查，未部署）

正式仍 2.4.4、验收 0/8。核查脚本 website/official/tests/gate6-distribution-live-check.py
实跑 10/10 PASS：release.json(app.qfremote.top/release.json)=product.json=下载页
版本/URL/大小/SHA 三方一致，Win 122,133,944B、Android 54,260,943B 线上 HEAD 一致，
无 3.0 正式版标称，Apple 敬请期待（3.0.1）。

## dl 迁移顺序（3.0 发布时，任一步失败停在上一步可回滚）
1. 新包先入 dl/ 并真下载验大小+SHA+包内版本，旧包保留。
2. release.json 用 make-release-json.js 生成+签名+--check，暂不翻牌。
3. product.json 与下载页同批改版（sizeText 统一 MiB），三方对账脚本全过。
4. 翻 release.json（minUsable 显式定，不默抬）→ 官网页上线 → 冒烟四域。
5. 观察期后才清旧包；回滚=release.json/product.json/下载页三件同回旧版。

## 16 件现网残留（东京 /srv/qfremote-website/，公网可达已实测抽查 5 件 200）
assets/app.js、persona zip×8、dafeiyu zip、product.json.bak×4、read_pet_memory.py、
verify_v41.py。清单与哈希见 night-20261230 live-sha256-20261230.txt。
清理须生产批准：先整包备份→移出 web 根→冒烟八页+下载→观察→删备份外副本。
本候选未删现网任何文件。

## 残余
product.json sizeText 仍 MB、下载页 MiB（数值同为 MiB 换算，文案待统一批）；
官网路线（official 七页 vs 快照）未定；dl/ 目录本身 404（无列表，预期）。
