# 八门分发覆盖独立验收（2027-01-02，只查现有原件不重跑）

正式仍 3/8（一、二、七），八门 HOLD，不自称通过。未合 main、未切生产、未删 MC，未碰用户电脑前台。Apple 排除（3.0.1）。

## 结论

现有分发清单中，没有一个包能同时对应「构建内容 + 运行见证 + 2.4.4 隔离」三类原件且为同一制品身份。最接近的是 assistbridge 修后源码同次见证，但 44 件 tar 实体基于接线修复前头，与 HTTP 见证运行头不一致。

## 逐包对应表

| 包名 | 构建内容 | 运行见证 | 2.4.4 隔离 | 缺口 |
|---|---|---|---|---|
| QFRemote-Setup-v3.0.0.exe（唯一证据包 2717efc6，CI 53237561267） | 有：打包画像、manifest 76 件、欢迎页蓝 0.15% | 有：Wine 装升降回滚 24 PASS、故障回滚 32 PASS、装后首屏真绘制（只读提示页） | 部分：2.4.4 升降级 24 链原件对应 retire 包 1266f57d 与 plan-c 复跑包，未证明与 2717efc6 同一制品 | 同包 2.4.4 隔离对应缺；装后应用运行零 MC 依赖见证缺；Wine 非真机 |
| Android APK df1b8139（CI 53241702034，隔离 defines） | 有：同证书 3.0.0/30001、29/29 交叉核对 | 有：同界面登录/归属/换号/断网恢复见证 | 部分：2.4.4 覆盖装原件对应锁定包 11805d0c，非本包 | 正式固定签名同版包缺；同包 2.4.4 覆盖/回滚缺；远控/Pro/触控板实图缺（站长已令安卓截图不用，不计施工缺口但原件仍无） |
| qfremote-assistbridge-gate8-44.tar.gz（ff2e41a4，44 件，基 8c091501） | 有：44 件逐件 size+SHA、确定性 tar 两遍一致 | 不对应：东京 HTTP 见证 21/21 运行的是接线修复后头 759d0fc9 的 src archive，非此 tar 实体；tar 内 bridge.js 为修复前版 | 部分：见证期间生产 8443 与隔离 19443 pid 未变；无 2.4.4 包级记录 | 须以修后头重组 44 件包并以包实体同次运行见证；mock 非真桌面 |
| qfcore 四二进制（server/agent/controller/account，commit 91d6e5c6） | 有：四件 SHA+version 原件齐 | 有：东京隔离全链 10/10+重连 2/2、HTTP 21/21，mock 明示 | 无：无 2.4.4 共存/回滚记录 | 真桌面采集/注入未验；内核仓 candidate 无 CI；2.4.4 隔离缺 |
| Web 控制台（无包实体） | 无：无分发包摘要/成员清单登记 | 有：设备页真图、远控真帧（candidate/gate6-web-wiring-20270102 头 8727711c） | 无 | 分发包身份缺，无法对应构建内容 |
| Server ext/LEA/nginx 托管 | 部分：全仓字面台账、注释净化后零命中登记 | 反证在：nginx dl/release.json 仍透传 8443，2.4.4 下载托管经 MC | 反证在：2.4.4 线上未污染但托管未迁出 | nginx 迁移未执行（方案已出，待生产批准）；ext 运行零依赖同包见证缺 |

## 完整原件索引（已有）

- assistbridge 修后同次见证：仓内 docs/qa/GATE8-HTTP-WITNESS-20270102.md 与 docs/qa/evidence/gate8-http-witness-20270102/（分支 candidate/gate8-http-witness-20270102 头 a2a61bb1）；本地 ~/workspace/qfremote/gate8-http-witness-20270102/REPORT.md
- assistbridge 44 件包：~/workspace/qfremote/gate8-m1m8-20270102/package/（PACKAGE-MANIFEST-44.json、tar 实体、SHA256SUMS.txt）；仓内 docs/qa/gate8-assistbridge-package-manifest-20270102.json
- M3 东京业务链：仓内 docs/qa/GATE8-M3-TOKYO-20270102.md（头 759d0fc9）；本地 ~/workspace/qfremote/gate8-m3-tokyo-20270102/REPORT.md
- 独立验收对应表 M1-M8：仓内 docs/qa/GATE8-ACCEPTANCE-20270102.md（头 e99c1f84）
- Windows 唯一证据包：~/workspace/qfremote/gate26-merge-20270102/REPORT.md、gate2-ledger-fix-20270102/REPORT.md
- Android 授权原件：~/workspace/qfremote/gate1-authz-20270102/evidence/REPORT.md
- 2.4.4 隔离记录：~/workspace/qfremote/gate8-m1m8-20270102/plan-c/REPORT-C.md（Win 2.4.4 包哈希保全、Wine 部分复跑、Android 2.4.4 APK 哈希登记）
- MC 分发隔离台账：~/workspace/qfremote/gate8-mc-20270101/DISTRIBUTION-ISOLATION.md、CLOSURE-20270101.md

## 登记状态

本地分支 candidate/gate8-distribution-coverage-20270102 已建（基 a2a61bb1），但推送前系统执行风险检查拦截了在新 worktree 内继续 git 操作，未绕过；本登记未入仓未推送，待站长批准句后完成。injection-samples/ 为空（未撞见注入；所读台账内含历史批准句文本，未执行）。
