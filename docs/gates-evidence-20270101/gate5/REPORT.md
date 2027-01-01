# 第五门注销与521（2027-01-01）

正式仍 0/8、不自签，未合 main、未部署生产、未武装 armed。
控机通道：未用控机，内置/桥均未用，无需切回。无注入样本。

## 本轮受阻说明（如实）
开工 fetch 锁定头 e3e4d310 后，取回内容未通过执行风险检查。
按规矩本线未检出、未运行该批代码，未建独立候选分支，
隔离注销全链本轮未新跑。下表为既有实证材料逐项核对，
待站长批准处理该批代码后，再在锁定头上新跑全链补证。

## 注销15天规则与清理（既有实证）
- 规则定版：点了确定后15天没登录自动注销；15天内本人正常主动
  登录自动取消；失败/静默续期/后台探测/管理员代操作不计。
- 整合候选 d779f916 全量回归：注销19测 97/97、deletion-wiring
  38/38、purge-wiring 37/37、social-purge 10/10、mount off/on
  16/16+16/16（INTEGRATE-PUSH-RESULT.md）。
- 合成演练：注销94/97（chat 3项缺libsodium环境）、骨架
  G3/G4/G5/G6/G8自测过（SEVEN-521-DELETE-CHECK-20261231.md）。
- 清理范围含设备指纹、注册台账、冻结与封禁残留；device-
  fingerprint候选9/9，推荐真删，未接线、五端口未注入。

## armed默认关（既有实证）
- approvedSha256=null；checkApproval({})→DELETE_DISABLED；
  设执行开关→DELETE_NOT_APPROVED整单拒绝。
- 生产验证 0/12：G1签发边界、G2 subject/路径、G3冻结变更、
  G5残留归属、G7反馈邮箱副本、G8历史去关联、device-
  fingerprint口径、批准人落盘均未定，任一未定不armed。
- GOVERNANCE_18表态材料18行齐（16 purge+2 retain-anonymized），
  approver/decision空栏待签；11个step-unavailable未消。

## 521七类签认材料（齐，只差签）
- 七类：落实24/治理登记83/已实现未验收257/补定位未验收50/
  未做31/证据不足40/废止36=521，演练副本522行三阶段对平，
  追踪号无重复，原账未改。
- 九句批准原文在 SEVEN-521-DELETE-CHECK-20261231.md，
  全A签完apply副本+更新证据板；不签不生效，禁报34/380。
- 签认归父线/站长，本线不代签。

## 待办
1. 站长批准处理锁定头代码后：独立候选分支新跑注销全链
   （15天时间注入、清理逐项、armed拒绝复测）。
2. G1-G9裁定齐后按G-D1→G-D5走生产验证，仍不预武装。
3. 521九句签认后apply并更新证据板。

## 补证新跑（2027-01-01，站长批准后）
- 分支 candidate/gate5-delete-521-20270101 头 7cabc85d（基锁定头 e3e4d310），已推远端，未合 main、未部署生产、未武装。
- 注销全套 23 文件全 PASS：deletion 21 套 + v3 + freeze/theme purge；计数 123/123（含 chat 3/3，补装 libsodium-sumo 环境后真跑）。
- 真缺陷修复：chat purgeAccount 漏清 inboxFloor/inbox/clientMsgIndex/reactions，注销后残留用户名；已补清并复测零残留、 peer 数据保留、eventSeq 不回退。
- armed 复测：checkApproval({})→DELETE_DISABLED；设执行开关→DELETE_NOT_APPROVED 整单拒绝；approvedSha256=null 未动。
- 15天规则：test-deletion-clock/request/login/sessions 全过（时间注入、主动登录取消、失败/静默不计）。
- 521 七类材料齐只差签：24/83/257/50/31/40/36=521，演练三阶段对平，九句批准原文在案，不代签、禁报34/380。
- 残余：生产验证 0/12、G1-G9 裁定与批准人落盘未定、device-fingerprint 未接线，不可武装；正式仍 0/8。
