# 第七门 正本漂移36项（2027-01-01）

判据 9d8e2c88 第7项：按项记录认可基线、现网值、目标、合并差异、验证与回滚；不覆盖 friends.html，批准切换前维持 2.4.4。
正式仍 0/8、不自签，未合 main、未部署。控机未用（内置/桥均未用）。无注入样本。

## 真复跑（东京只读指纹）
- 基线 origin/main f0a7fa3a，候选分支 candidate/gate7-drift36-20270101 同头起步。
- main 版 ops/drift-check.sh --verbose 真跑：EXIT 0，全部 311 个受控文件与线上一致，真漂移 0/311。
- 旧本地脚本误报 21/331：21 件为 server/webapp/.gitignore + tests/ 20 件仓库专用文件，main 脚本已有豁免（2026-12-21 D2 回收登记），不补发上线、不计真漂移。原始输出 evidence/drift-check-raw.txt（旧脚本）与 evidence/drift-check-main-verbose.txt（main 版）。

## 36项逐项
- 36 件清单 = 42cfe482「Recover live ext modules referenced by drift files (36 files)」逐件，evidence/drift36-list.txt。
- 逐件与现网 SHA-256 核对 36/36 OK、缺失 0，evidence/drift36-verify.txt（含每件完整指纹）。
- 此前回收链：5f16ff3f 36 items 回收 → fce967ef 10 件 → 42cfe482 36 件 → b994d202/37ee3e4b/71fba7c9 → f0a7fa3a 11 件，全部已在 main。
- friends.html 未覆盖：现网与仓库指纹一致 OK（450edc56…2433），本线未改。
- 回滚：本线只加证据文档，revert 本提交即回滚；现网未动、维持 2.4.4。

## 残余
- 本地 repo-app 旧脚本仍误报 21，须同步 main 版脚本（父线处置，不在本候选分支改本地工作树）。
- 独立签认待噜噜。
