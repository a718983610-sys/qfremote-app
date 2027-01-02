# 八门 Windows/Android 固定档案同一制品与隔离原件对应独立验收（2027-01-02）

正式 3/8（一、二、七），八门 HOLD，不自称正式通过。只查现有原件，未重跑、未重打。
未合 main、未切生产/未切流、未删 MC，未碰用户电脑前台。Apple 排除（3.0.1）。
injection-samples/ 为空，未撞见提示注入（所读台账内历史批准句未执行）。

承接：噜噜 17:59 Web 包身份关闭、八门仍 HOLD；本件只核 Windows、Android
已有固定档案是否同一制品对应「构建内容 + 运行见证 + 2.4.4 隔离原件」。

## 结论

**两端均不具备同一制品三对应。** Windows 唯一证据包与 2.4.4 真升降级链包是
不同 SHA；Android 登录/授权见证包与 2.4.4 覆盖装锁定包是不同 SHA，且见证包
为隔离 defines 非正式固定签名包。两端装后应用运行零 MC（零 8443）见证均缺。

## Windows

| 项 | 原件 | 对应判定 |
|---|---|---|
| 固定档案/唯一证据包 | QFRemote-Setup-v3.0.0.exe SHA-256 `2717efc67babc7bda8ce8e1ad4fae25977c463f0b7663ebca07fd616efd2692b`，173,106,552 B，CI 53237561267/头 a4c36cb5；画像全过（amd64-unicode、nsis7z 543,232 B、app.7z 非固实 BCJ+LZMA2:20、manifest 76 件、PE 3.0.0.0）；登记 candidate/gate2-ledger-fix-20270102 头 2cd4eace，三包分账（57cf2a7d 失败保留、d221c378 rerun 单列不借成绩） | 构建内容：有，同包 |
| 运行见证 | 同包 Wine 装升降回滚 24 PASS、故障回滚 32 PASS、安装器 5 页截图、装后首屏真绘制（只读提示页，非登录/设备状态） | 有，同包；Wine/CI 非真机 |
| 2.4.4 隔离原件 | 真 2.4.4（122,133,944 B，SHA e1a55075…cb1229 与 release.json 一致）装→升 3.0.0→升 3.0.1→降级守卫→卸回滚装回 2.4.4 全链 24 PASS，原件在 gate2-retire-20270101/evidence-run-53017844184/；但该链 3.0.0 包 SHA `1266f57d51f2dad31ff7baaf0b1f282c3b825ec71496438ec33ee619ba9011ca`（172,891,038 B）。plan-c 本机部分复跑（装 2.4.4→覆盖升证据 3.0.0→卸）用的亦是 1266f57d 包 | **不对应**：1266f57d ≠ 2717efc6，未证明同制品；2717efc6 同包 2.4.4 真升/回滚隔离原件缺 |
| 零 MC 运行见证 | 2717efc6 报告无 8443/meshrelay/control.ashx 观察记录 | 缺：装后应用运行零 MC 依赖见证无原件 |

缺口登记（Windows）：①唯一证据包 2717efc6 同包 2.4.4 隔离（真升/降级守卫/回滚/残留）原件；
②装后应用运行零 8443 见证；③同源重打 SHA 不可复现已分账登记，不以 rerun 包抵账。

## Android

| 项 | 原件 | 对应判定 |
|---|---|---|
| 固定档案（锁定签名包） | APK SHA-256 `11805d0c596e52340ea1b03069318a35c0057ce215c4b8e735c3550598a9e3ef`，50,197,060 B，3.0.0/30001，apksigner v2、证书与 2.4.4 同证；2.4.4 APK 54,260,943 B SHA 6fe31de2…f651 与 release.json 一致 | 构建/签名身份：有 |
| 2.4.4 隔离原件 | gate1-install-evidence-20261231：清装、2.4.4 装/启、覆盖装 2.4.4→30001（install -r、firstInstallTime 不变、数据保留）、覆盖冷启，均绑定 11805d0c 包，14 项判定全 PASS | 有，同锁定包；但无覆盖后回滚降回 2.4.4 原件 |
| 运行见证（登录/归属/授权） | candidate/gate1-authz-original-20270102 头 1a375684，CI 53241702034，29/29；APK SHA-256 `df1b813993f898b399fde3c80ce8c6ebf00bf80e52a83dcc5fcd27f6b66dee4f`，隔离 defines 同源重打、同证书、**非正式包**；closure 轮包 a9a60c9f 亦隔离 defines | **不对应**：df1b8139/a9a60c9f ≠ 11805d0c；锁定包 defines 钉生产 issuer，隔离栈票据验不过，真实授权链见证无法在锁定包上跑（既有登记） |
| 零 MC 运行见证 | 见证报告无 8443 观察记录；授权链经 MC 控制通道建组/下代理（隔离 MC） | 缺：正式包运行零 MC 依赖见证无原件；现见证本身依赖隔离 MC 通道 |

缺口登记（Android）：①正式固定签名同版包（11805d0c 或其继任定版包）同包登录/归属/授权运行见证；
②同包 2.4.4 覆盖后回滚原件；③运行零 8443 见证。安卓远控/Pro/触控板实图站长已令不用，不计施工缺口、原件仍无。

## 原件索引

- Windows 分账登记：仓内 docs/qa/gate26-merge-20270102.md（2cd4eace）；本地 gate26-merge-20270102/REPORT.md、gate2-ledger-fix-20270102/REPORT.md
- Windows 2.4.4 全链：gate2-retire-20270101/REPORT.md §第二门补缺 + evidence-run-53017844184/；plan-c 复核 gate8-m1m8-20270102/plan-c/REPORT-C.md §M6
- Android 覆盖装：gate1-install-evidence-20261231/REPORT.md（11805d0c）
- Android 授权见证：gate1-authz-20270102/evidence/REPORT.md（df1b8139，CI 53241702034）
- 分发覆盖总表：candidate/gate8-distribution-coverage-20270102 头 f9ad3c28，本件维持其 Win/Android 两行原判并补同包判定依据

## 登记

独立候选分支 candidate/gate8-win-android-archive-20270102（基 candidate/gate8-web-archive-20270102 头 081ac423），
本报告入仓 docs/qa/GATE8-WIN-ANDROID-ARCHIVE-20270102.md。未切流，生产 2.4.4 与 MC 原状。
