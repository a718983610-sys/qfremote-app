# 第六门分发官网报告（2027-01-01）

正式仍 0/8、线上 2.4.4。分支 candidate/gate6-distribution-20270101 头 801d7a53（基 e3e4d310），已推，未合 main、未部署生产。控机未用（内置/桥均未用）。无注入样本。

逐项：
1. 下载链 ✅ 线上实测：qfremote.top/download/ 200，两包 HEAD 200 大小与登记一致（Win 122,133,944B / Android 54,260,943B）；dl/ 目录 404 无列表（预期）。
2. release.json ✅ app.qfremote.top/release.json 2.4.4，与 product.json、下载页版本/URL/大小/SHA 三方一致；核查脚本入仓实跑 10/10 PASS。
3. dl 迁移顺序 ✅ 已落 docs/release/gate6-distribution-20270101.md（新包入 dl→生成签名不翻牌→三方对账→翻牌上线→观察后清旧，含回滚）。
4. 16 残留 ⚠️ 清单逐件核实（app.js、persona zip×8、dafeiyu zip、product.json.bak×4、py×2），抽查 5 件公网 200 可下载——是真暴露，清理须生产批准（备份→移出 web 根→冒烟→观察），本线未删现网。
5. 版本文案 ✅ 无 3.0 正式版标称、3.0 未开放下载、Apple 敬请期待 3.0.1；残余 product.json sizeText MB vs 下载页 MiB 待统一批，官网路线未定。
