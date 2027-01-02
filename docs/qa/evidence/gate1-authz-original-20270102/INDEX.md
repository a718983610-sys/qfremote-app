# 第一门独立授权原件：真实授权链建设备绑定（2027-01-02）

正式仍 **1/8（仅第七门过），第一门 HOLD**，不自称正式通过，等噜噜复审。
Apple 排除。未合 main、未部署生产、未发布、未开注销开关、
未改冻结件/版号/下载清单。通道：未用控机（CI 模拟器 + 本地 node，
内置/桥均未用）。真机未用。无注入样本。

## 为什么重跑

噜噜 2027-01-02 11:16 复审：closure 轮 26/26 与同包正向目录、主动
登出均有记录，旧两缺口结论撤销；只差本次样本的独立授权原件——预置
台账（recordBinding 直写）不能单独证明归属具有真实授权来源。
本轮不重复改判据口径，只把设备来源换成真实授权链后同包复验全链
（UI 全链必须同包，故整轮 CI 重跑；协议判据新增 3 项授权链检查，
26→29 项）。

## 授权链（谁授权、经什么动作写台账）

1. A 注册后以 A 身份开 MC 控制通道，A 创建自己的设备组
   （authz-mc-createmesh A 200，组 id 只记 SHA-256）。
2. A 下载该组代理安装包（3,809,443 B，SHA-256 记 witness.json）
   并运行，真实节点连上且只对 A 可见
   （authz-node-visible-to-A 200，设备 id 只记 SHA-256/截断）。
3. A 已认证控制台会话 POST /api/lea/v1/devices/{id}/rebind
   （authz-a-rebind-own-device 200）：路由先验节点对 A 可见、
   svc 通道存在性、未绑他人，三关全过后才 recordBinding 写台账，
   trigger='manual-rebind'。
4. 台账回读：owner=A、binding_epoch=1、state=ACTIVE、
   trigger=manual-rebind、A 设备数 1、B 设备数 0
   （authz-ledger-binding 200）。
5. 独立审计原件：路由写台账时发出的 lea-rebind 审计行
   （trigger_reason=manual-rebind、old_epoch=0→new_epoch=1、
   new_owner=A），脱敏摘录在 authz-original.json
   （authz-audit-lea-rebind 200）。
6. 全程无 preset-bind-to-A 直写步（verify 判据
   authz-no-direct-ledger-preset-step PASS）。

如实登记：addmeshuser 给 svc 授权一步 MC 回包超时（witness.json
authz-mc-addmeshuser svc 0），但 rebind 存在性关仍通过（svc 为隔离栈
管理员、节点在其通道清单内），绑定不是靠这一步放行的；可见性关
用的是 A 自己的会话节点清单，B 抢绑仍三路 403。

## 同包复验结果

- 分支 candidate/gate1-authz-original-20270102，见证头
  2cd0e86900b518349e1af3a020188be243c698b9，CI run 53241702034
  **success**（11m14s，全步绿）。
- APK SHA-256
  df1b813993f898b399fde3c80ce8c6ebf00bf80e52a83dcc5fcd27f6b66dee4f
  （3.0.0/30001 隔离 defines 同源重打、同证书，非正式包）。
- 交叉核验 **29/29 PASS，defect=null**（原 26 项 + 授权链 3 项：
  authz-chain-steps-200、authz-original-owner-trigger-audit、
  authz-no-direct-ledger-preset-step）。
- UI：A 登录正向显示「QFRemote 设备 4aec」当前显示 1 台，B 不可见，
  离线诚实失败，同屏恢复仍同一设备；8 检查点同 pid=3445。
- 泄漏扫描：证据无 A/B/C 用户名/密码原文（scrub 后 grep 零命中），
  账号只用 A/B/C 标签与 SHA-256，设备/组 id 只记 SHA-256/截断。

## 残余（照记，不扩大范围）

- 顶替登录旧票窗口（freshLogin 未发吊销，旧票 ≤90 秒到期）另列。
- 安卓 4 败基线既有（closure 轮已实证），本轮未重跑安卓全量。
- Windows 登出接线不属第一门。正式包/真机不在本线。
- 正式验收等噜噜复审签认。

证据原件：CI 产物 gate1-witness-evidence（run 53241702034）+ 本地
~/workspace/qfremote/gate1-authz-20270102/evidence/（105 件）；
本目录 index.json 登记 10 件关键原件字节数+SHA-256。
