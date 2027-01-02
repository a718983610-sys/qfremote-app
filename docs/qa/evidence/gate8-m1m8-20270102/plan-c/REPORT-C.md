# 八门补证子线 C 报告：M5 nginx 迁移方案 / M6 2.4.4 共存回滚隔离记录 / M7 同头 CI 登记（2027-01-02）

> 背景口径（父线任务书）：QFRemote 正式 3/8，八门 MC 清零 HOLD，生产 transport 仍 legacy，
> nginx dl/release.json 仍透传 8443，线上 2.4.4。本线只出方案与隔离记录：
> **未切生产、未改东京配置、未合 main、未碰用户电脑前台**（无内置/桥使用）。
> 无注入样本（`injection-samples/README.md`）。
> 本线新证据在 `plan-c/evidence/`（nginx-rehearsal.log、static-hash-check.log、wine-partial.log）。

## 一句话结论

M5 迁移方案已备齐到可执行粒度（静态托管三步+回滚+观察期，候选片段本机真 nginx 复演通过），
但**迁移本身未执行、记录仍缺执行段**；M6 隔离记录已整理成册（CI Wine 全链 24 PASS 原件可查
+ 本机今日部分复跑装/升/卸通过），真机与 3.0.1 见证包本地复跑仍未验；
M7 同头 CI **两头均无**（应用头 8c091501 check-runs=0、内核头 91d6e5c6 check-runs=0，gh 实查），
最近一轮同头 CI 在应用前一头 675bae9f（桥绿、两类既有红）。三项均不冒充销账，八门仍 HOLD。

---

## M5 nginx 迁移方案（只出方案，不切生产）

### 现状实证

- 仓库正本 `server/nginx/qfremote-proxy`（应用仓 candidate/gate8-fullchain-20270102 头 8c091501 树内实查）：
  - `:100-108` `location ~* ^/dl/([^/]+\.(exe|apk|zip|txt))$` → `proxy_pass https://127.0.0.1:8443/$1`；
  - `:315-320` `location = /release.json` → `proxy_pass https://127.0.0.1:8443`（注释自认「现由兜底透传 8443」）。
- 清单实物 `server/meshcentral/public/release.json`：version 2.4.4，
  Win `https://app.qfremote.top/dl/QFRemote-Setup-v2.4.4.exe`（122,133,944 B，
  sha256 `e1a55075…cb1229`）、Android `.../dl/QFRemote-v2.4.4.apk`（54,260,943 B，
  sha256 `6fe31de2…f651`），minUsable 2.4.4。客户端只认 URL，换托管零客户端改动。
- 今日只读探活：`HEAD https://app.qfremote.top/dl/QFRemote-Setup-v2.4.4.exe` → 200、
  `Accept-Ranges: bytes`、Server nginx/1.24.0（响应头带 MC 控制台面 CSP，侧证仍经 8443 透传）。
  本线随后 GET 全包验哈希（见 M6），与清单 size/sha256 逐字一致——线上 2.4.4 更新链当前完好。
- 既有候选（2026-12-30 夜 mc-cutover，未部署）：静态根 `/srv/qfremote-release/`
  （release.json + dl/，www-data 只读）+ 两 location 改 alias，URL 与清单内 url 全不变；
  部署/对账脚本 `night-20261230/mc-cutover/deploy/{deploy,verify}.sh`、候选片段
  `candidate/qfremote-release.locations.conf`；第六门迁移顺序在
  `docs/release/gate6-distribution-20270101.md`（新包入 dl→生成不翻牌→三方对账→翻牌→观察后清旧）。

### 本机复演（今日新证据，evidence/nginx-rehearsal.log）

本地 nginx 1.24.0 挂候选片段（静态根换 plan-c/evidence/nginx-test/srv，
release.json 用仓库实物、dl 包用 1 MiB 合成载荷，不冒充真包），127.0.0.1:18099：

| 用例 | 结果 |
|---|---|
| nginx -t | syntax ok / test successful |
| GET /release.json | 200、application/json、与实物逐字节一致（848 B） |
| HEAD /dl/QFRemote-Setup-v2.4.4.exe | 200、octet-stream、Content-Disposition attachment、Accept-Ranges bytes |
| Range bytes=0-9 | 206、10 B、与源文件前 10 字节一致 |
| /dl/evil.exe/extra、/dl/x.sh、/release.json/、/dl/missing.exe | 404 |
| POST /release.json | 403（limit_except GET HEAD） |
| /dl/../../etc/passwd（--path-as-is） | 400 |

首跑全 403：worker（www-data）读不了家目录路径——与 mc-cutover 当夜教训同因；
复演改测试 conf `user root;` 后全过。**生产含义**：静态根必须建在 www-data 可读路径
（/srv 下）且部署脚本已有 `sudo -u www-data test -r` 前置检查，权限不对中止，不许带病切。

### 三步迁移（批准后东京执行，本线未执行）

**第 0 步 前置（只读，可先行）**
1. 东京只读盘点 MC public 实物清单（文件名/size/sha256）与现行 nginx 两锚点各 1 处确认，
   与仓库 `qfremote-proxy` 漂移比对；漂移未清不进第 1 步。
2. 备份现行 nginx 配置整份（带时间戳）+ MC public 清单快照，备份路径登记进执行记录。

**第 1 步 静态托管就位（不切流量）**
1. 建 `/srv/qfremote-release/{release.json,dl/}`，属主 www-data、只读；
   从 MC public 逐件拷贝（release.json 入根、包入 dl/），**不移动、不删 MC 原件**。
2. `verify.sh` 对账：每件 size+sha256 与 MC 原件一致、清单内 url/size/sha256 三方一致、
   `sudo -u www-data test -r` 全过，才许进第 2 步；任一不一致停在此步（现网零影响）。

**第 2 步 切 location（唯一动现网一步）**
1. `deploy.sh`：漂移检查（两锚点各 1 处 + 8443 透传仍在）→ 备份配置 → 精确替换两 location
   为候选 alias 片段（正则与现行一致：单段文件名+exe/apk/zip/txt，不放宽；
   release.json 加 `Cache-Control: no-cache`，dl 加 attachment，两处 limit_except GET HEAD）
   → `nginx -t` → reload → 冒烟（release.json cmp 逐字节、dl 两包 HEAD size 一致、
   Range 206、POST 403、目录 404）。任一步失败自动回滚（见下）。
2. 冒烟全过后陌生人路径验一遍：2.4.4 客户端更新检查读到同一清单、真下载 Win 包验
   size+sha256+包内版本；Android 同理。URL 未变，旧客户端无感。

**第 3 步 观察期与收尾**
1. 观察期建议 ≥7 天且覆盖至少一次真实更新检查高峰：每日核 nginx access log 中
   /release.json 与 /dl/ 的 2xx/4xx/5xx、Range 请求占比、与迁移前基线比对；
   MC 8443 侧确认 dl/release 流量归零（其余 MC location 流量另账，不在此步处理）。
2. 台账四处路径登记同步更新（make-release-json 默认 --out、FINGERPRINTS.md、
   drift-check.sh、windows/README.md）；发版生成器 --out 改指静态根。
3. 观察期无异常后，MC public 内 release.json/dl 包才可随 MC 删除批次一并清理
   （另批）；静态目录与备份配置保留至 MC 删除完成。3.0 新包发布时按第六门顺序
   （新包入 dl→生成清单不翻牌→三方对账→翻牌→观察后清旧）走，不与本次托管迁移同批。

### 回滚

- 第 2 步任一失败或观察期异常：还原第 0 步备份配置 → `nginx -t` → reload →
  冒烟同第 2 步清单（此时应恢复 8443 透传行为）；静态目录留着不影响现网。
- 回滚不依赖 MC 数据恢复（原件未动）；回滚后 dl/release 仍经 MC，M5 回到未迁移状态，
  须登记失败原因再议，不许连环重试切。
- 触发回滚的硬指标：冒烟任一不符、更新检查读不到清单、dl 5xx 出现、
  下载包哈希与清单不符。

### M5 仍缺（如实）

迁移执行记录全缺：东京只读盘点、静态根同步对账、切 location、观察期日志均未做，
须生产批准后执行并留原件；本方案+本机复演不替代执行证据。nginx 其余 MC location
（控制台兜底等）不在 M5 范围，属 MC 删除另账。

---

## M6 2.4.4 共存回滚隔离记录

### 既有证据整理（原件可查，非本线自报）

1. **CI Wine 全链 24 PASS / 0 FAIL**：分支 candidate/gate2-retire-markers-20270101 头 16c61673，
   run 53017844184 success。链路：CI 下载线上 2.4.4 真包（122,133,944 B，
   SHA `e1a55075…cb1229` 与 release.json 一致并校验）→ Wine 装 2.4.4（DisplayVersion=2.4.4）
   → 升 3.0.0 → 升 3.0.1 见证（标记文件保留、包内 node v24.24.0 真跑）
   → 直接降级 3.0.1→3.0.0 被降级守卫拦截（1 秒 rc=2、版本保持 3.0.1）
   → 卸 3.0.1 残留扫描干净 → 装回 2.4.4 版本确认 → 卸 2.4.4 扫描干净
   → 装 3.0.0 → 卸 3.0.0 完整残留扫描干净。
   残留扫描覆盖：安装目录、ProgramData QFR/QFRemote、AppData 三处、HKLM/HKCU 卸载键、
   HKLM SOFTWARE\QFR、HKCU Software\QFRemote、服务（QF 匹配）、计划任务（QF 匹配）。
   原件：`gate2-retire-20270101/evidence-run-53017844184/gate2-windows-installer-16c61673…/`
   （wine-chain.log 逐项 PASS 24 条、failcount=0、三份 residue 扫描 found=0、
   online-2.4.4.txt、SHA256SUMS）；报告 `gate2-retire-20270101/REPORT.md` §第二门补缺。
   本线今日复核：wine-chain.log 内 PASS 计数=24、尾行 `FAIL=0`，与报告一致。
2. **更早四场景 20 PASS**：run 53007246822（装 3.0.0/升 3.0.1/回滚/卸），同目录
   evidence-run-53007246822；锁定树版 run 53003018804 亦 20 PASS（gate2-windows-20270101）。
3. **线上未污染**：第六门实测 qfremote.top/download/ 200、两包大小与登记一致、
   release.json 2.4.4 三方一致、官网无 3.0 正式版标称；3.0 候选包只在 CI artifact
   与本地证据目录，未进 dl/、未翻 release.json、未合 main（gate8 DISTRIBUTION-ISOLATION §3）。
4. **回滚包现状**：2.4.4 Win 包全 workspace 此前无带哈希保全副本（旧登记「全 workspace
   一份、未做带哈希备份实跑」）；Android 2.4.4 APK 在 gate1-install-evidence-20261231/
   （54,260,943 B）。今日补：线上 dl 全包 GET 一份存
   `plan-c/evidence/QFRemote-Setup-v2.4.4-plan-c.exe`（122,133,944 B，
   sha256 `e1a55075e50edcd8a3dda38fe409c15f0390527fe5a8989ea667907378cb1229`，
   与 release.json 逐字一致）——即日起本目录即一份带哈希回滚副本；
   是否再异地备份（如云盘）待父线定，本线未外发。

### 本机今日补跑（evidence/static-hash-check.log、wine-partial.log）

- 静态校验：3.0.0 证据两 exe `sha256sum -c SHA256SUMS-3.0.0.txt` 双 OK
  （Setup `1266f57d…` 172,891,038 B、QFRSetupAdmin `8c337670…`）；
  Android 2.4.4 APK sha256 `6fe31de2…f651`、54,260,943 B，与 release.json android 段一致。
- Wine 部分复跑（隔离前缀，本机 wine-9.0；**非全链**）：线上 2.4.4 包（哈希如上）
  静默装 → DisplayVersion=2.4.4；证据 3.0.0 包覆盖升 → DisplayVersion=3.0.0、
  QFRemote.exe 与 host/node.exe 在位；卸载 rc=0，卸载器异步收尾后复核：
  drive_c/QFRemote 不存在、HKLM/HKCU 卸载键均查无、ProgramData 只剩 Microsoft（QFR 已清）。
  过程如实：首跑前缀放 /tmp（tmpfs 512M）爆盘 rc=53 全败，移至 plan-c/evidence 重跑通过；
  卸载后 5 秒快照仍见文件系卸载器未收尾，20 秒后复核才全清（日志两段都留）。
  前缀（690M）验后已删，日志保留。

### M6 未验项（如实标）

- 真 Windows 真机装/升/降/卸、LEA 服务真起、隐私锁真机行为：未验（现证据 Wine/CI）。
  站长 12-28 已定真机不用、以隔离/同版包证据为准——是否仍按此口径销账由验收方定，
  本线只登记证据形态，不自签。
- 3.0.1 见证包本地无副本，全链 24 项今日只复跑其中装 2.4.4/升 3.0.0/卸三段；
  降级守卫、回滚装回 2.4.4、残留全扫描今日未本地复跑（CI 原件在，见上）。
- 2.4.4 与 3.0 同机**共存**（双装并行）从未验证：现链路是覆盖升级+卸载回滚，
  同目录双版本并存不在安装器设计内；若验收判据要求真共存，须另行定义与施工。
- Android 2.4.4→3.0 覆盖升级/回滚的同等隔离链：本线未查到与 Windows 24 链同级的
  原件记录（APK 哈希与登录链证据在，升降级链缺），登记为缺。
- 回滚副本异地保全未做（仅 plan-c 本地一份+线上 dl 原件）。

---

## M7 同头 CI 登记（gh 实查，2027-01-02 16:3x CST）

查询方式：`gh run list --branch <分支>` + `gh api repos/<仓>/commits/<头>/check-runs`。

### 应用仓 a718983610-sys/qfremote-app，candidate/gate8-fullchain-20270102，头 8c091501

- **同头 CI：无。** 该分支全部 9 条 run 最新头为 675bae9f；头
  `8c091501671f19a27518ca613dfed2d9c501e0e8` 的 check-runs total_count=0。
- 8c091501 相对 675bae9f 的内容：钉四内核二进制 + 东京隔离全链证据入固定树
  （docs/qa 证据件与 manifest 登记，提交信息自述）；即包组件未变、登记件新增，
  但按同头判据仍算无 CI，不拿前一头冒充。
- 最近一轮同头 CI（头 675bae9f，workflow_dispatch 三类，2027-01-02T04:47Z）：
  | workflow | run | 结论 |
  |---|---|---|
  | Video session regressions（桥回归） | 53250162916 | success |
  | Bot CI - Web & Server Candidate Packages（候选包静态门） | 53250165817 | failure（known-residue ledger 既有漂移，windows/android 件，非本分支引入） |
  | Windows integration2 test | 53250168749 | failure（windows 套件 3 红：lock-v2-retirement、session-defense-a、test-mode-gates，非本分支改动范围） |
  前两轮（头 6b3fe284、5abb6f64）同三类 run 号与红因登记在仓内
  `docs/qa/gate8-fullchain-identity-20270102.md` §③，与 gh 查询逐号一致。
- 补齐路径（未执行，待批准/派单）：对头 8c091501 以 workflow_dispatch 重跑上述三类
  （三 workflow 均含 workflow_dispatch，树内实查）；两类既有红不修则同头 CI 仍是
  「有运行、两红一绿」，销账口径（须全绿还是登记既有红）由验收方定。
  candidate-offline-source-checks 无 dispatch、design-tokens 不在默认分支、
  release-check 含 Apple、android 候选门 paths 未触发——不可触发原因已登记在仓内 §③。

### 内核仓 a718983610-sys/qfcore，candidate/gate8-qfcore-fullchain-20270102，头 91d6e5c6

- **同头 CI：无。** 该分支 run 列表为空；头
  `91d6e5c6134d543f1afba09f782e3782a46bc5c0` 的 check-runs total_count=0。
- 原因（树内 `.github/workflows/ci.yml` 实查）：push 只触发 feat/s01、feat/s02-*、
  feat/s03-*、feat/s04-*、feat/s05-*、feat/k-* 分支，PR 只对 main/feat/k-integration；
  candidate/* 推送不触发。ci.yml 含 workflow_dispatch，可手动指定该分支补跑（未执行）。
- 本地替代证据（内核线登记，非 CI）：fmt 过、clippy -D warnings 过、
  controller input 单测 4/4、transport 单测 29/29（gate8-fullchain REPORT-kernel）。
  本地绿不冒充 CI 绿。

---

## 汇总：三项状态与下一步

| 项 | 本线交付 | 仍缺 | 下一步（须批准/派单） |
|---|---|---|---|
| M5 nginx 迁移 | 三步方案+回滚+观察期+本机复演通过 | 执行记录全缺 | 生产批准后按方案执行并留原件 |
| M6 2.4.4 隔离 | 记录成册（CI 24 PASS 原件+今日部分复跑+回滚副本带哈希保全） | 真机、3.0.1 本地全链、Android 升降级链、真共存定义 | 验收方定口径；缺链另派隔离线补 |
| M7 同头 CI | 两头实查均无、最近一轮三 run 登记 | 8c091501 与 91d6e5c6 同头运行 | workflow_dispatch 补跑四件（应用三类+内核 ci.yml） |

正式口径不变：八门 HOLD，本报告不自称任何一门通过。未合 main、未切生产、
未改东京配置、未碰用户电脑前台。无注入样本。
