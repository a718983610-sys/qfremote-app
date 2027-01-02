# 八门补证子线A报告（M1/M2/M4/M8）

- 日期：2027-01-02（本地执行，东京只读取回）
- 源：应用仓 `candidate/gate8-fullchain-20270102` 头 `8c091501671f19a27518ca613dfed2d9c501e0e8`（实查一致，工作树干净）
- 范围：只做本地组包/本地运行/东京隔离目录只读取回；未改生产、未合 main、未切流、未碰用户电脑前台。
- 注入：未撞见疑似提示词注入，`injection-samples/` 为空。

## M1 整体44件包实体 — 已补齐

- 包实体：`package/qfremote-assistbridge-gate8-44.tar.gz`
  - 大小：7,848,174 B
  - SHA-256：`ff2e41a49ea45aa40b6c464b208915b3cff7a6b17b154766c980436a742f3ad7`
  - 内容：恰好 44 件 = 40 件仓内文件（按 manifest 原路径）+ 4 件外部二进制（`kernel-bin/qfcore-{controller,account,server,agent}`）；manifest 本身不入包（避免第45件），在包外登记。
- 确定性：条目排序、mtime=0、uid/gid=0、uname/gname 空、gzip mtime=0 无文件名、PAX 格式、仓内 0644/二进制 0755。连组两遍 SHA-256 完全一致（可复现）。
- 逐件校验：组包前 44 件逐件与源 manifest `docs/qa/gate8-assistbridge-package-manifest-20270102.json` 的 size+SHA-256 全对上（40/40、4/4，零不符）；组包后回读 tar 逐件复验哈希全对上。
- 登记文件（`package/` 内）：
  - `PACKAGE-MANIFEST-44.json`：44 件逐件 path/kind/size/sha256 + 包摘要 + 源分支/头/源 manifest packageDigest `f8465b7033560fc4138f28c0dc2965cc5a7e9d0d6ea16790479e47489b4f9b2f`
  - `SHA256SUMS.txt`：包 SHA-256 + 大小 + 件数
  - `source-manifest-gate8-assistbridge-package-manifest-20270102.json`：源 manifest 副本（溯源用）
- 注：源 manifest 里旧 `tarball` 字段是「仅40件仓内」的旧包（`2fda910f…`），本包是含4二进制的44件组合包，两者不同，勿混。

## M2 qfcore-account --version 原件 — 已补齐

- 目录：`account-version/`（`command.txt`/`stdout.txt`/`stderr.txt`/`exit-code.txt`/`binary-sha256.txt`/`run-utc.txt`）
- 本地实跑 `kernel-bin/qfcore-account --version`，exit=0，stderr 空，stdout 原文：
  - `qfcore-account 0.1.0-alpha (commit 91d6e5c6134d543f1afba09f782e3782a46bc5c0, built 2027-01-02T07:31:12Z)`
- 二进制 SHA-256 `3bdd0e061896822dc56addb156c468991c4705dc0d0abf98d671178695547c2f`（1,041,192 B），与 manifest externalComponents 登记一致；版本串与 manifest 登记的 version 一致。

## M8 前三跑失败原件 + M4 strace/ss 原件 — 已取回

- 通道：`~/workspace/qfremote/tokyo-ssh.sh` 只读；源 `/opt/qfcore-candidate-20261231/evidence/`。未写东京任何文件。
- 取回内容（`tokyo-retrieved/evidence/`，共 167 件）：
  - 前三跑全量：`20270102-071940/`（54 件）、`20270102-072747/`（55 件，含空标记 `.stop-sampler`）、`20270102-072909/`（55 件，含空标记 `.stop-sampler`）；每跑含 17 步 meta/stdout/stderr + `SUMMARY.md` + `strace-ports.log` + `ss-samples.log`。
  - 第四跑（成功跑）仅补 M4 相关三件：`20270102-073430/strace-ports.log`（262 B）、`ss-samples.log`（46,161 B）、`SUMMARY.md`（1,210 B）。其 SUMMARY 与仓内证据 `docs/qa/evidence/gate8-fullchain-20270102/SUMMARY.md` 哈希一致（`95a2f375…`），证明取回的正是仓内那跑的原件；仓内证据目录实查无 strace/ss 文件，M4 缺口属实、本次补上。
- 完整性：取回前在东京对 165 件算 SHA-256（`tokyo-retrieved/REMOTE-SHA256SUMS.txt`），本地落盘后 `sha256sum -c` 165/165 OK、0 失败。另 2 件空 `.stop-sampler` 不在远端 glob 清单内，已在 `INVENTORY.json` 注明。`INVENTORY.json` 逐件登记 167 件 path/size/sha256。
- 前三跑失败面（据各跑 SUMMARY 原件）：
  - 071940：input FAIL rc=2、file-put-get FAIL、clipboard FAIL；connect-frames PASS 30 帧。
  - 072747：connect-frames FAIL rc=1 0/30 帧、input/file/clipboard 均 FAIL。
  - 072909：仅 input FAIL rc=1，其余 connect/file/clipboard PASS。
  - 三跑共同：preflight-token EXPIRED 后 reissue-token PASS（新令牌文件 0600 留在东京主机，未取回）。
  - 073430（对照）：全 PASS，zero-8443 PASS（ss_8443=0、strace_8443=0、strace_19443=341）。

## 脱敏检查（取回件全量扫描）

- 扫描口径：私钥头、Bearer、token/secret/password/api-key 赋值、JWT 形态、长 hex/长 base64 串，逐文件计数（不打印值）。
- 结果：无私钥、无 Bearer、无赋值式密钥、无 JWT。`token` 字样均为元数据（token_id/account/session/过期时间、命令里的令牌文件路径），令牌文件本体不在 evidence 内、未取回；`.key` 仅命令中 `account.key` 路径引用（3 处）及权限名 `input.keyboard`，无密钥内容。长 hex 为 commit/SHA-256/设备状态指纹，与仓内已有证据同类。
- 结论：无须剔除或打码，167 件原件整份保留；隔离检疫副本已删除。
- 提醒：`ss-samples.log` 含东京隔离进程的 IP:端口与 pid（证据本意），入仓前父线知悉即可。

## 未做/边界

- 未把任何文件提交进应用仓、未合 main、未部署、未切生产；本目录为补证材料，入仓与否由父线定。
- 东京只读：仅 `ls/find/sha256sum/tar czf -` 读操作。
