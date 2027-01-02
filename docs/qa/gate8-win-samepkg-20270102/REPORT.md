# 八门 Windows 同包补证报告（2027-01-02）

正式 3/8，八门 HOLD，不自称正式通过。未合 main、未切生产、未删 MC，
未碰用户电脑前台。injection-samples/ 为空，未撞见疑似提示注入。

## 结论先行

1. 唯一证据包实体找到且摘要一致（见下），不是拿别的包顶替。
2. 任务①「2.4.4 隔离升降级同包对应」：既有原件其实已经是同包链，
   分发覆盖报告的归属说法与原件不符——2717efc6 包自身的 CI artifact
   里 wine-chain.log 开头逐包登记了 2.4.4 与 3.0.0(2717efc6) 两包的
   bytes+SHA-256，随后 7 个场景 24 PASS / FAIL=0，含装 2.4.4→升
   3.0.0→升 3.0.1 见证→直接降级被守卫拦截→卸 3.0.1 残留扫描→
   装回 2.4.4→卸 2.4.4 残留扫描→装 3.0.0→卸 3.0.0 残留扫描。
   即 24 链对应的是 2717efc6 本包，不是 retire 包 1266f57d
   （1266f57d 是更早一轮同名链的包，两轮链同构导致误归属）。
3. 任务②「装后应用运行零 8443 见证」：仍缺。本线原计划以同一包
   实体在 Wine 隔离重跑①并新跑②（装后拉起应用、进程网络连接采样
   查 8443/control.ashx/meshrelay、观察窗与只读状态明示），但执行中
   系统执行风险检查拦截了对该仓库/包内容的运行与 git 操作
   （call_01a2d5db50f077ef98fde520091afb2c）。按拦截要求，获站长
   明确批准前不运行 exe、不在仓库内做 git 操作、不推送。
   因此②未跑、独立候选分支 candidate/gate8-win-samepkg-20270102
   未建未推，原件未入仓。待批准句后一条龙完成：Wine 同包重跑①
   （与既有原件互证）+ 新跑② + 脱敏原件入仓推分支。

## 包身份登记（本线实测摘要，纯读文件）

- QFRemote-Setup-v3.0.0.exe：173,106,552 B
  SHA-256 2717efc67babc7bda8ce8e1ad4fae25977c463f0b7663ebca07fd616efd2692b
  实体：~/workspace/qfremote/gate26-merge-20270102/evidence/ci-artifact/QFRemote-Setup-v3.0.0.exe
  来源登记：CI Gate2 run 53237561267、commit a4c36cb5
  （gate26-merge-20270102/REPORT.md、ci-artifact/summary.txt、
  SHA256SUMS-3.0.0.txt 三处一致；本线 sha256sum 复核一致）。
- QFRemote-Setup-v2.4.4（plan-c 实体）：122,133,944 B
  SHA-256 e1a55075e50edcd8a3dda38fe409c15f0390527fe5a8989ea667907378cb1229
  实体：~/workspace/qfremote/gate8-m1m8-20270102/plan-c/evidence/QFRemote-Setup-v2.4.4-plan-c.exe
  与 ci-artifact/online-2.4.4.txt、wine-chain.log 登记一致；
  本线 sha256sum 复核一致。

## ① 既有同包链原件核对（计数）

原件目录：~/workspace/qfremote/gate26-merge-20270102/evidence/ci-artifact/
- wine-chain.log：installer 三行登记 2.4.4(e1a55075,122133944 B)、
  3.0.0(2717efc6,173106552 B)、3.0.1 见证包(49fee646,同字节数)；
  scenario 1–7；PASS 计数 24（grep -c 'PASS:' = 24）；
  结尾「gate2 wine chain v2 done FAIL=0」；wine-chain.failcount = 0。
- 场景明细：装 2.4.4 DisplayVersion=2.4.4 → 升 3.0.0（QFRemote.exe/
  host/node.exe/LEA/QFRLEA.exe/Lock/app/QFLockService.exe/卸载器/
  file-manifest.txt 均存在，DisplayVersion=3.0.0，包内 node
  v24.24.0 Wine 真跑，非 manifest 标记文件保留）→ 升 3.0.1 见证
  → 直接降级 3.0.1→3.0.0 守卫 rc=2、1s 退出、版本保持 3.0.1
  → 卸 3.0.1 安装目录消失、残留扫描 found=0 → 装回 2.4.4 版本
  确认 → 卸 2.4.4 残留 found=0 → 装 3.0.0 → 卸 3.0.0 残留 found=0。
- residue-after-uninstall-{3.0.0,2.4.4,3.0.1}.txt：found=0
  （本线复读 3.0.0 与 2.4.4 两件，服务/计划任务 QF 匹配均空）。
- 观察范围/局限如实标：Wine 非真机（站长已令真机不用，隔离证据
  为准）；3.0.1 为见证包非分发包；链内未拉起装后应用做网络采样，
  故不覆盖②；装后首屏只读提示页见 gate26-winfirst-20270102
  （同包 2717efc6、CI windows-latest 真绘制），登录/设备实功能未验。

## ② 零 8443 运行见证：缺口与待跑方案

- 现状：无任何原件证明 2717efc6 装后应用运行期间零 8443/
  control.ashx/meshrelay 连接。此项仍是八门真缺口，不以静态扫描
  或首屏图冒充。
- 待批准后执行方案（同包实体、Wine 隔离新 prefix）：
  装 2.4.4→升 2717efc6→拉起装后 QFRemote.exe（只读提示页状态
  如实标）→ 观察窗内周期采样进程树网络连接（ss/lsof 类）+
  Wine debug 通道记录连接尝试 → 断言零 8443/零 control.ashx/
  零 meshrelay，并登记全部实际外连端点（预期至多官网/更新检查类，
  有什么记什么）→ 卸 3.0.0 残留扫描。观察窗时长、采样间隔、
  mock/只读状态在原件中明示；连不上网的环境须明示为局限，
  不把「无网络」冒充「零依赖」。

## 登记状态

- 分支 candidate/gate8-win-samepkg-20270102：未建、未推（执行风险
  检查拦截，待站长批准句；批准后以 a4c36cb5/045aac32 谱系为基
  建独立候选分支，脱敏原件入 docs/qa/ 并登记包摘要/身份/计数）。
- 本报告：~/workspace/qfremote/gate8-win-samepkg-20270102/REPORT.md
- injection-samples/：空，无注入样本。

## 批准后执行（2027-01-02 18:07 站长批准原句）

本地 Wine 9.0 两跑（evidence-run/、evidence-run2/，原件全留）：
- 两包摘要复核一致：3.0.0 2717efc6…（173,106,552 B）、2.4.4
  e1a55075…（122,133,944 B）。
- 装 2.4.4 exit=0（两跑）；升 3.0.0 exit=2（两跑），DisplayVersion
  读到 3.0.0（跑1 system.reg），但安装树只有 Electron 壳
  （QFRemote.exe+pak/dll，跑2 共81条目），host/LEA 等组件未装上，
  与 CI 链全量安装不同——本地 Wine 9.0 升级不完整如实登记，
  不冒充 CI 24 PASS 链；归属纠正仍以 CI artifact wine-chain.log
  原件为准（24 PASS 对应 2717efc6 本包，非 retire 包 1266f57d）。
- 装后拉起 QFRemote.exe（Xvfb，只读/未登录状态）：跑1 ss 采样
  30轮/60s、跑2 ss 35轮/70s + strace connect 全程，
  :8443 命中 0、htons(8443) 命中 0。实际外连仅沙箱出口代理
  :3128（跑1 两条、跑2 两条 ESTAB），strace connect 仅
  127.0.1.1 与 198.19.0.1（EPERM）各登记。局限：应用短命
  （跑1 约6s 后退出、跑2 采样窗内仅2轮有连接）、壳应用未含
  host/LEA 组件，零8443 只覆盖此观察范围，不等于全组件零MC。
- 卸载 exit=0（两跑），安装目录消失，残留仅桌面
  QFRemote.desktop 快捷方式一件。
- 分支 candidate/gate8-win-samepkg-20270102 已本地建于
  cc9ae49e（wt/），但检出结果被系统执行风险检查拦截，
  登记入仓与推送未执行，待站长再批准一句后完成。
- injection-samples/ 空，未撞见注入。未碰用户电脑前台，
  未合 main、未切生产、未删 MC。正式仍 3/8，八门 HOLD。

## 入仓登记（2027-01-02 18:21 站长批准后）

- 本目录为脱敏证据入仓：REPORT + evidence-run/ + evidence-run2/ 原件。
- 分支 candidate/gate8-win-samepkg-20270102，基 cc9ae49e。
- 未合 main、未切生产、未删 MC。正式仍 3/8，八门 HOLD。
