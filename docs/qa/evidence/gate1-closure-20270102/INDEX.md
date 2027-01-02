# 第一门补证合流：正向归属 + 登出吊销闭合候选（2027-01-02）

正式仍 **1/8（仅第七门过），第一门 HOLD**，不自称正式通过。Apple 排除。
未合 main、未部署生产、未发布、未开注销开关、未改冻结件/版号/下载清单。
通道：未用控机（CI 模拟器 + 本地 node，内置/桥均未用）。真机未用。
无注入样本（evidence/injection-samples/ 为空）。

## 合流链

基 `b0e140cd` → A `candidate/gate1-positive-ownership-20270102` 头
`ba482709`（见证头 305d17bd + 证据索引）+ B
`candidate/gate1-logout-revoke-20270102` 头 `80f474e7`
→ merge `c9aec99c`（零冲突：A 只改 CI 见证脚本/workflow/索引，B 只改
server native-*/ext 一行/安卓 port/wire，文件零重叠）
→ closure 见证断言提交 `e11480a6`
→ 分支 `candidate/gate1-closure-20270102`（已推远端）
→ 见证 CI run `53239399388` **success**
→ APK SHA-256 `a9a60c9f8de367f5946f9e72031af4e04711468eb077cc967489016db0c915c0`
（com.qfremote.android 3.0.0/30001，隔离 defines 同源重打、同证书
`a3fde275…f141f`，非正式包）

closure 提交改动（5 件）：见证脚本断言更新（登出窗须有网关
`native-gateway-logout-revoke` 成功事件；垫片 `logout-revoke` 是 web xid
路径，单独计数、永不充数）、协议闭合链（旧票 401/重登新票）、workflow
触发分支加 closure、prod 装配吊销成功时发脱敏事件（账号只记 SHA-256，
无票据/会话标识）。

## 判据原始计数（交叉核验 26/26 PASS，defect=null）

协议层（同隔离栈 witness.json，33 步全预期内）：
- A 目录 200 devices=1（预置设备 `qfd_648e8b06…cd4f`），A revalidate 自有 200。
- B 目录 200 devices=0；B 抢绑三路全 403（revalidate
  NATIVE_ACCESS_DENIED / LEA rebind FORBIDDEN / self-bind
  QFR_LEA_NOT_BOUND）；抢后 A 仍 devices=1。
- 闭合链：A 新会话目录 200/1 台、identify 200 → 网关 logout 200
  revoked=true → 旧票目录 401、旧票 identify 401（NATIVE_AUTH_REQUIRED）
  → 重登新票（与旧票不同）目录 200/1 台 → 该会话再登出 200
  revoked=true → A 原会话目录仍 200/1 台（同账号其他会话不受影响）。
- C 原链：http 目录 403、垫片登出旧 cookie 401、旧原生票 401。

UI 层（同一 APK、同一进程 pid=3649、8 检查点同安装戳、哈希链 66 条
链头 `a8719aa5…fe05`、独立实时见证 41 事件）：
- A 登录正向显示预置设备 1 台；A 登出设备消失回「重新登录以查看设备」，
  **logout-a 窗内网关吊销事件恰 1 条**（authorityClosed=true,
  registryClosed=true）。
- B 登录「暂无可查看设备」；B 登出 **logout-b 窗内网关吊销事件恰 1 条**。
- 垫片 logout-revoke 事件全程 1 条（C 链），未计入登出窗判据。
- 离线登录 A 诚实失败「登录未完成」，offline 窗 native-login POST=0。
- 同屏恢复 A 重登仍正向显示同一预置设备；UI 后复查 A=1 台、B=0 台。
- 本地下载产物独立复算 verify 同 PASS 26/26（scrub 后见证尾随重读
  产生重复事件行，本地复算窗计数为 2/2、结论不变；CI 原始判定
  41 事件、窗计数 1/1 已原样保留在 witness-verify.json，复算件另存
  witness-verify-local-recompute.json）。泄漏扫描：无票据原文。

## 安卓 4 败处置（不修、定归属、不把红说绿）

`product_directory_timeout` 3 例 + `product_gateway_retry` 1 例：
- 基线同跑实证：对纯基线 `b0e140cd`（ci/gate1-witness-20270101 头）
  派发 android-analyze-test run `53239313533`，同 4 例失败、名单逐字
  一致（android-baseline-failures.txt 与 android-closure-failures.txt
  diff 为空）。
- closure 头 run `53239399452` 同 4 败；B 头 run 53237935683 同 4 败。
  新增 wire 2 例在 closure run 通过，flutter analyze 通过。
- 两测试文件不导入本线改动的 port/wire；失败断言为页面文案可见性/
  时序（文案在 lib 中均存在），属 product_native_page 既有问题，
  非本线引入。本线不做冒险小修（本地无 Flutter、页面状态机改动
  风险大于收益），留原始证据待页面线处置。安卓候选门结论仍为
  failure，不冒充绿。

本地回归：native 五件 27 测 21 过 6 跳 0 败（与 B 线同数）。

## 残余（如实登记，本线不扩大范围）

- freshLogin 顶替旧会话的 _closeSession 路径未发吊销（界面切号先走
  logout；旧票 ≤90 秒到期）。复用 _revokeRemote 即可补，另行。
- Windows 端无登出接线（服务端动作对 windows/ios/ipados 票据同样
  有效，端侧接线另行）。Apple 排除不变。
- 预置绑定为 LEA 台账直写口径（同 A 线）；正式包/真机不在本线。
- 安卓 4 败基线既有，待页面线修。
- 正式验收仍等噜噜签认；本证据为隔离全链，非正式通过。

证据原件：CI 产物 gate1-witness-evidence（run 53239399388）+ 本地
`~/workspace/qfremote/gate1-closure-20270102/evidence/`；固定树
`docs/qa/evidence/gate1-closure-20270102/` index.json 登记 21 件
关键原件字节数+SHA-256。
