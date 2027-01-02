# 八门 Android 同包补证（2027-01-02）— 正式包同包三项见证完成

正式仍 3/8（一、二、七），八门 HOLD，不自称正式通过。未合 main、未切生产、
未删 MC、未正式发版、未碰用户电脑前台。无注入样本
（`injection-samples/` 为空）。

站长 2027-01-02 18:22 批准原句后执行。

## 正式包实体（同头 1a375684 源码）

- 工作流 `.github/workflows/android-gate8-samepkg.yml`，成功运行
  **53284963348**（首跑 53284192668 因 2.4.4 下载在隔离 DNS 重定向后
  超时失败，已如实保留；正式包在首跑亦组出 b0fbca13…，与成功跑
  字节数相同、哈希不同系构建时间戳，未冒充同包）。
- 正式包：生产 defines（仓库 vars 六件）、**无 networkSecurityConfig
  隔离 CA 变体**、固定证书签名（apksigner v2，证书 SHA-256
  `a3fde275…f141f`，与 2.4.4 同证）。
- 成功跑包：50,328,132 B，SHA-256
  `5e4497b7a9380cf5d2dac73497d776f4eb8f58d0ab7394f6e6f8231d4e41c2cd`，
  versionCode 30001 / 3.0.0。静态字面扫：control.ashx 0、meshcentral 0、
  :8443 0（仅登记，不替代运行时采样）。
- 同一 APK 文件跑完全程：前后哈希一致（same-formal-apk-file PASS）。

## 三项见证（模拟器 UI 判据 19 PASS / 0 FAIL，OVERALL PASS）

① **诚实失败**：清装→首屏「重新登录以查看设备」→登录表单→隔离栈账号 A
登录。隔离栈公开标识（gateway/authority/deployment/webAsset）对齐生产
vars、marker 与生产 var 一致（provision 断言），仅 issuer 签名密钥隔离
自生成。服务端 ext 日志证请求到达：`POST /license/api/qfcore/native-login/v1`
200（10:37:58Z）；界面显示「登录未完成。请点"重新登录以查看设备"重试。」
无设备列表、无退出登录、无假登录。正式包钉生产 issuer 公钥、隔离票据
验签被拒属设计预期，**未冒充登录成功**；设备/远控入口未达如实登记。
登录成功仍只剩 (a) 生产后端测试账号 (b) 接受隔离 defines 同源包
df1b8139 两条路待定夺。

② **2.4.4 覆盖/回滚**：2.4.4 包官网下载、SHA-256
`6fe31de2…f651` 校验 OK（54,260,943 B）。装 2.4.4→启动→植数据标记
（root 写 app 数据目录，明示模拟数据）→覆盖装正式包：firstInstallTime
不变、标记保留、versionCode 30001、冷启 pid 在。降级 `install -r`
被拒（INSTALL_FAILED_VERSION_DOWNGRADE）；`-r -d` 实测成功降回。
卸后装回 2.4.4 启动成功，标记消失（数据不保留，如实登记）。

③ **零 8443**：runner tcpdump `tcp port 8443` 全程命中 0；模拟器 ss
采样 24 轮 / 1013 行，`:8443` 命中 0。观察范围为本轮模拟器会话全程。

## 入仓

分支 `candidate/gate8-android-samepkg-20270102`：工作流+脚本提交
fb1fbddb、下载顺序修复 7a1b160a、证据登记提交见分支头。
证据 `docs/qa/gate8-android-samepkg-20270102/evidence/`（73 件，
logcat-full 3.9MB 未入仓、留 CI artifact 14 天）。账号脱敏为
ACCOUNT-A/REDACTED，密码不入证据。

## 残留缺口

- ①登录成功/设备/远控在正式包+隔离后端原理不可达，待 (a)/(b) 定夺。
- 模拟器非真机（站长已令真机不用）；2.4.4 首屏 UI 文本为空（旧包
  界面未被 uiautomator 读出），启动以 pid/截图为据。
- 本登记不关闭八门其余分发/切流缺口。
