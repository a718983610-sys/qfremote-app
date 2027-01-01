# 第二门残余攻坚报告：退役标记销账（2027-01-01）

正式仍 0/8，未合 main、未签名、未上架、未部署生产。
控机：未碰用户电脑（无内置/桥使用，无通道切换需报）。

## 分支与 Run
- 分支 `candidate/gate2-retire-markers-20270101`，基线锁定头 e3e4d310，
  头 8ac42bde（已推远端，CI 专用构建出包）。
- CI run **53007246822** success（15m9s）：CI 内从源码重编三伴随件 →
  预构建门 → 同画像打包 → 打包后扫描 → Wine 四场景，全绿。
- 证据 `evidence-run-53007246822/`（含两 exe、扫描 JSON、Wine 日志、SHA）。

## 逐项
1. LEA 清旧逻辑重编：删 G2 旧 agent 子进程看门狗（约 220 行）；
   script.run 脚本白名单清空、一律 fail-closed 拒绝
   （detail=script-whitelist-empty，路径/最终路径校验保留）；
   gen_whitelist 去退役脚本项。QFRLEA.exe 标记扫零。
2. 隐私锁找到源码：`candidate/windows-lea-lock-src-20261228` 的
   `windows/privacy-lock/src`（Go）入树；验密已是 HTTPS 核验面
   （/license/api/verify-password）；删退役直连更新源白名单
   （只剩登记服务器 /dl/）；dispatch 投递说明改通用文件通道。
   四 exe（Service/UI/lockctl/updater）重编，go test 全过，标记扫零。
3. 连带清零（否则打包后扫描仍红）：QFSysHelper 删 heal 命令
   （只剩 install-lock）；Electron 删自愈阶梯/agent-heal.js/
   qf-agent-heal.ps1 出包，手动修复 IPC 保留形状回报 skipped/retired，
   presence 解析内联（新鲜窗 120s 与原一致）；隐私锁 install.ps1
   注释清标记并重刷 syshelper 白名单。
4. 标记扫零实证：本地 `check_qfcore_source_inputs.py` =
   **PREBUILD_OK**（三伴随件 markers=[]）；CI 预构建扫描 PASS
   （20 件 0 失败）、打包后扫描 PASS（payload+两安装器 14 件 0 失败）。
5. 同画像重打包：makensis amd64-unicode、nsis7z.dll 543,232 B、
   app.7z 非固实 BCJ+LZMA2:20、host/node.exe v24.24.0 入包，
   release-gate + winpkg-check 通过（CI 步骤 success）。
6. Wine 四场景复跑：装 3.0.0 / 升 3.0.1 / 回滚（降级守卫拦截后
   卸载重装 3.0.0）/ 卸全清，**20 PASS / 0 FAIL**。

## SHA 登记（CI 产物，本地复核一致）
- QFRemote-Setup-v3.0.0.exe（172,890,779 B）
  `35e96cdba6d30bc4442f32db2d4a49a38488fb5262aedfb04d4d6919cc4e6573`
- QFRSetupAdmin.exe（172,576,941 B）
  `2d30204f9c8178bc270c48fbd69a180a07129f37ef6cd9ba9adef682a6055247`
- 升级见证 3.0.1 外层
  `9088ee01505f4b1da0e424aaf924f360e6632c8189b19e3955cfda8ab5e35c86`
- CI 重编伴随件：QFRLEA `e83f8d0f…`、QFLockService `eeb9edbe…`、
  qf-lockctl `06ea7514…`、QFSysHelper `2dd74e5e…`
  （全表见证据 companion-sha256.txt；与仓内提交 exe 因工具链版本
  不同哈希不同，安装器内为 CI 重编件，来源可追溯）。

## 本地测试
- 隐私锁 go test ./... 全过（本地+CI）；sys-helper-test 41/41；
  d09-build-check pass；check-electron-safety 0 违规；
  main.js 语法检查过；syshelper whitelist --check 过。

## 残余（如实）
- 退役标记这一项已销账；正式 0/8 不变（其余门未过）。
- Wine 见证非真机；真 Windows 装升卸、LEA 服务真起、隐私锁
  真机黑屏/解锁仍待真机或隔离 VM。
- script.run 白名单为空是刻意 fail-closed；未来新增脚本须重新
  登记白名单+哈希+重编。
- 手动「一键修复」入口现回报 retired，不再实际修复旧 agent；
  UI 文案若仍承诺修复需另行对齐（未在本线改渲染层文案）。

## 第二门补缺（2027-01-01，噜噜 HOLD 三项）
- 分支头 16c61673，CI run 53017844184 success；证据 evidence-run-53017844184/。
- 升级改真包：CI 下载线上 2.4.4（122,133,944 B，SHA e1a55075…cb1229 与 release.json 一致并校验），
  Wine 装 2.4.4（DisplayVersion=2.4.4，HKCU 卸载键）→ 升 3.0.0 → 升 3.0.1 见证，标记文件保留，node v24.24.0 真跑。
- 降级超时根因：外层 installer-outer.nsi 6 处 MessageBox 无 /SD，静默模式挂弹窗等点击
  （旧链 exit=124 超时）；已全部补 /SD IDOK。直接降级 3.0.1→3.0.0 现 1 秒退出 rc=2，版本保持 3.0.1。
- 回滚：卸 3.0.1 → 残留扫描干净 → 装回 2.4.4 版本确认 → 卸 2.4.4 扫描干净 →
  装 3.0.0 → 卸 3.0.0 完整残留扫描干净。全链 24 PASS / 0 FAIL。
- 残留扫描范围：安装目录、ProgramData QFR/QFRemote、AppData 三处、HKLM/HKCU 卸载键、
  HKLM SOFTWARE\QFR、HKCU Software\QFRemote、服务（QF 匹配）、计划任务（QF 匹配）。
  首跑发现空 ProgramData\QFR 目录与空注册表键残留，已修卸载器（RMDir 空目录 +
  DeleteRegKey /ifempty）后复跑全清。
- 新包 SHA：Setup 3.0.0 `1266f57d51f2dad31ff7baaf0b1f282c3b825ec71496438ec33ee619ba9011ca`（172,891,038 B），
  QFRSetupAdmin `8c3376705207ebc39d7443624fa28ccc56916d477feaafb20fe775f398293d97`，本地复核一致。
- 残余：Wine 非真机；B2 核定清单批准、真机装升卸/LEA 真起仍待。正式仍 0/8，未合 main 未发布。
