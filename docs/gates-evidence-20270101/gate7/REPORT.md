# 第七门 API 与说明书（2027-01-01）

正式仍 0/8、不自签，未合 main、未部署生产。控机未用（内置/桥均未用）。

分支 `candidate/gate7-api-manual-20270101` 头 `826fec31`，基锁定头 `e3e4d310`，已推远端。
构成：锁定头 + gate3 发钥修复（46728e57，parseDeviceRequest/activeBinding）+ 说明书正本接线（1fdfb118，原 candidate/api-manual-wire-20261231 2f26e90d）+ 本门全链测试。

## 逐项实证（tests/gate7-api-manual-chain.test.cjs 5/5 PASS）

1. 自助生成：generate 成功，说明书随钥自动生成同屏返回；含 device_id、19 条完整命令逐条在正文、「密钥必须同说明书交付」原句；说明书不含 secret。
2. 说明书下载：本人可下、不含 secret；他人取不到（NOT_FOUND）。
3. 权限开关：默认全开（14 项中 dangerousConfirmation 按定版 opt-in 默认关，其余全开、master 开）；关 input 立即拒、openAll 立即恢复，同钥不换钥 verify 仍过。
4. 撤销：本人撤销立即生效（verify/说明书同死）；他人不能撤销。
5. 重新生成：同设备新钥替换旧钥，旧 secret 立即失效。
6. planQuota 未定版不编数：quotaTotal=null，说明书无额度数字、无「不限」宣称。

相邻回归：api-manual.test 19/19；gate3 desk + bot desk + permission-settings 合跑 13/13。

## 残余（如实）

- Dart 镜像 api_manual.dart 未编译（无 dart/flutter 环境），安卓入口未实走。
- planQuota 仍未定版，生产额度权威表缺；正文不写数字是诚实状态不是完成。
- 生产开启/部署待批准；说明书正本为 20261231-rebuild 重建版（reconstructed:true），非父线原件。
