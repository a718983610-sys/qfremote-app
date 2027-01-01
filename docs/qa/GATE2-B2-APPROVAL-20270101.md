# Windows B2 核定清单批准材料（2027-01-01）

正式仍 0/8。候选分支 `candidate/gate2-b2-fault-rollback-20270101`，
未合 main、未签名、未上架、未部署生产。本材料供批准人（噜噜）核定；
执行线已填实哈希但**未自批**，清单 status 仍 `PENDING_PARENT_B2`。

## 待批清单（12 件）

来源：CI run **53093767811**（success）从源码重编后实测
（`tools/win-package-check/check_b2_pinned.py` 产出 b2-hashes.json），
已写入 `tools/win-package-check/b2-companions-sha256.json`。

| 件 | 路径 | 字节 | SHA-256 |
|---|---|---:|---|
| QFRLEA.exe | `windows/lea/QFRLEA.exe` | 738062 | `8a9d4740a5edfdbc0b878839dbdeb8a203167caf85cc42a285223057eae38505` |
| qf-lea-client.exe | `windows/lea/qf-lea-client.exe` | 336860 | `166fb2cb49d442fb436e7ec975a9657a0a23cdca9b4529769f139ec498512765` |
| QFLockService.exe | `windows/privacy-lock/app/QFLockService.exe` | 7781376 | `6f9f7da6f0c9b83fa73986ab70e1aad270ec6fa782567ff72f3176c5a8fa1d44` |
| qf-lockctl.exe | `windows/privacy-lock/app/qf-lockctl.exe` | 7778816 | `4b262964e94061f06587e1a6751b7abea087338da49023b05d3e23a8a6dba81d` |
| QFLockUI.exe | `windows/privacy-lock/app/QFLockUI.exe` | 3702784 | `ed7171c8966b11f01a56ab2b389aefc568069092834a247d9bd0a4cae03dbf84` |
| qf-lockupdater.exe | `windows/privacy-lock/app/qf-lockupdater.exe` | 3017728 | `2fc4bb6d41f18a0c2f68564e4e3be56592d36a3eab4eb0e9c3d7c38453e07290` |
| install-lea.ps1 | `windows/install-lea.ps1` | 63325 | `250e30dd97426e50d8818c3e181db3ed0e5b491d2da22a7e13d526e0b56fd9ea` |
| install-system-services.ps1 | `windows/install-system-services.ps1` | 13279 | `e4f06e5c1bc91ec8dff2b4fa48c3e6cfd7f0e2537315a644177380f640c2d816` |
| install.ps1 | `windows/privacy-lock/install.ps1` | 6673 | `161f7e18807c341f65e8d5fd16ffb4b5cea9fbfc06f600e32f3391286091dc4a` |
| install-upgrade.ps1 | `windows/privacy-lock/install-upgrade.ps1` | 4824 | `2ae693619b97c900ba7d42d0a373abf40e8881df293197bbda5ca3715186ce73` |
| uninstall.ps1 | `windows/privacy-lock/uninstall.ps1` | 1996 | `0a2cfd0cd7d4708a7b550f58405ee24d0cd8ed8dff3e9860df20afdd01fa5aa0` |
| install-manifest.template.json | `windows/privacy-lock/install-manifest.template.json` | 706 | `99e52c4352298e336922ec6cf193288461db91b3dbeff2ea9fa51239e654ee52` |

## 来源与可复现

- LEA 两件：`windows/lea/build.sh` 源码重编（mingw-w64 GCC 13-win32，
  固定 SOURCE_DATE_EPOCH、无 PE 时间戳/build-id、路径映射）。
- 隐私锁四件：`windows/privacy-lock/src` Go 源码重编（go.mod 钉 1.27.1，
  GOTOOLCHAIN=auto，`-trimpath -buildvcs=false -ldflags=-s -w`），go test 全过。
- 脚本六件：仓库原文；其中 install-lea.ps1 的载荷期望哈希由
  gen_whitelist.py --update-installer 按重编 LEA 哈希刷新后实测，
  故其哈希与 LEA 两件绑定、不可单独改。
- 退役标记预构建门 PREBUILD_OK、打包后扫描 PASS（同 run 证据）。
- CI 每轮重编后自动与钉版清单逐件比对（check_b2_pinned.py），
  任一漂移即红；改清单哈希须重新走本批准流程。

## 批准动作（批准人执行）

1. 核对上表与 CI run 证据 b2-hashes.json 一致；
2. 将 `tools/win-package-check/b2-companions-sha256.json` 的
   `status` 改为 `APPROVED_PARENT_B2`（只改这一行）；
3. 改后注入校验（verify_b2_injection.py）才放行，仍须来源分支/
   工作流/12 件精确匹配等既有门。

## 已知范围缺口（如实，待批准人定夺是否扩清单）

- B2 12 件不含 QFSysHelper.exe 与 QFUserHelper.exe（USH）：两者同样随包
  下发（syshelper 本轮已改可复现构建、CI 重编；USH 为仓库内二进制、
  本轮未重编）。是否纳入 B2 或另立清单，批准时一并定。
- 仓库内提交的伴随 PE 与 CI 重编件哈希不同（工具链差异）；安装器内
  为 CI 重编件，本清单钉的是 CI 重编件。仓库 PE 仅作源码缺失时兜底，
  不应被当作已核定件注入。
- Wine 见证非真机；真 Windows 装升卸、LEA 服务真起、隐私锁真机
  黑屏/解锁仍待真机或隔离 VM。
