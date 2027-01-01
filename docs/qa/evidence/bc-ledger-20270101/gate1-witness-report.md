# 第一门剩余补齐：安卓同界面独立连续见证（2027-01-01）

正式仍 **0/8**，不自签。未合 main、未部署生产、未发布。
通道：未用控机（CI 模拟器，内置/桥均未用）。无注入样本
（evidence/injection-samples/ 为空）。

## 结论：同界面连续 + 独立见证 PASS

分支 `ci/gate1-witness-20270101` 头
`b0e140cd6fa70420e804ca362baacc2c2821027e`（基 3cf368f2，代码基锁定
e3e4d310），run `53093992122` success，APK SHA-256
`00ed406771576b0ac0e59dbea5c94346a83172df46d3eda5b581a88999a0afad`。
产物 gate1-witness-evidence 已落盘本目录，本地独立复算 verify PASS。

补齐前缺口（上一轮 3cf368f2/run 53018521025）：恢复步 force-stop
重开断连续性；协议见证在 UI 前用 C 号跑、UI 期间无独立见证；
PID/安装连续性未证；离线判据弱（无失败文案也过）；B 登出无判据。

本轮做法：
- 同界面连续：首次启动后全程不 force-stop/不重装/不重开；离线恢复
  在同一失败屏上直接重新登录（recovery-same-screen PASS，失败文案
  仍在活屏）。8 个检查点同一 pid=3365、同一 topResumedActivity、
  同一安装戳（continuity.txt）。
- 哈希链：每张截图/UI dump 入 sha256 链（chain.txt 70 条，链头
  051a728a…b3b11 与 ui-summary 一致），事后逐文件复算完整。
- 独立见证：宿主侧进程 gate1ci-witness-live.cjs 在 UI 前启动，实时
  尾随服务端 ext.log 记 native 请求/logout-revoke（序号+观察时刻+
  哈希链 witness-live.jsonl），与 UI 脚本互不读取；verify 按步窗
  （steps.tsv）交叉核对：login-a/login-b/recovery 窗内服务端
  native-login 200+目录 200，offline 窗内 login POST=0。10/10 PASS
  （witness-verify.json）。
- UI 判据全 PASS：login-a-directory/logout-a/login-b-switch/logout-b/
  offline-no-fake-login（须诚实失败文案）/recovery-same-screen/
  online-recovery-login-a/no-crash/same-process/same-install。

## 本轮实证并修复的真缺陷

1. **租约时钟偏差零容忍致切号间歇登录失败**（run 53092567887 实证，
   证据留存 ../evidence-run1-fail/）：B 登录服务端 native-login 200
   后目录请求未发出，界面「登录未完成」，logcat 阶段
   `Native lease expired or not current`——客户端
   `issued > now` 即拒，设备时钟慢发行方 1 秒就在秒边界间歇失败
   （真机同病）。修：issued 在未来 ≤5 秒时等到点再 identify（保
   服务端 proof at>=issued 校验），>5 秒仍拒；过期/寿命>90s 不变。
   修复后 run 53093992122 全链 PASS。
2. **界面登出不吊销服务端原生票据**（见证实证，未修，登记残余）：
   logout-a/logout-b 窗内服务端无 logout-revoke 事件（垫片登出有），
   APK 登出只做本地 retire（qf_native_software_port.logout），旧
   原生票据在过期前仍有效。正规修复需原生装配新增带票据鉴权
   的登出动作（ext 层无票据校验 API，凭用户名吊销可被滥用踢人），
   属契约改动，建议单独立项，不在本见证线硬塞。

## 残余

- 上条登出吊销缺口（witness-verify.json defect 字段登记）。
- 隔离 defines 同头重出包口径不变（origin 仍 app.qfremote.top，
  模拟器 hosts+隔离 CA 指向 CI 栈）；正式包/真机不在本线。
- 正式 0/8 不变，等噜噜签认。
