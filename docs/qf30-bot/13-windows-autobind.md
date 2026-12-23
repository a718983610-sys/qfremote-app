# Windows 登录后自动绑机：父线入口清单

状态：**红**。本分支没有实现登录后自动绑机。没有改 `windows/autologin.js` 的 `planChatDevice()`，没有跳过 `device-enroll`。现网 2.4.4 不会在登录后自动绑定本机。3.0 安装包未发布。这不是通过，也不是已部署。

正式八项仍是 0/8。不要为了这一项签名或上架。

## 现在代码停在哪

按这个顺序读，不要改成“已经会绑”：

1. `windows/main.js` 的 `runLicenseGateCheck()`。会话建立后先 `reportDevice()`，再按许可裁决拦。这是上报设备码，不是登录即上线。
2. `windows/device-code.js`。本机设备码生成后用于上报和绑定。手填设备码仍然不算自动绑机。
3. `windows/autologin.js` 的 `planChatDevice()`。没有壳路径副本时走 `device-enroll`，还要再登记一次。不要把这一步删掉冒充已绑。
4. `windows/license.js` 的 `POST /license/api/device-report`。这是会话之后的另一步。
5. 下载页文案必须继续写“现网 2.4.4 不会在登录后自动绑定本机”。出现“登录后自动绑定”被写成 2.4.4 已有能力，就是倒退。

## 父线以后要补的入口（现在不要做）

每一条都要留下命令输出。缺一条就保持红。

1. 登录成功回调里，本机设备码由 `device-code.js` 读出，不手填。哈希口径与许可槽位一致（设备码的 sha256）。明文设备码不进日志、不进 git。
2. 同一回调调用现有的设备上报，再调用现有的绑定。绑定结果必须是本账号当前电脑槽里出现这台哈希。别人的账号、已解绑、已撤权，都不得绑上。
3. 槽满时不得挤掉别的设备来假装成功。普通合同仍是 2 台电脑。失败要显示现有的槽满文案，不要新造一句“已自动绑定”。
4. `planChatDevice()` 只有在上面的绑定回执是成功或 already 之后，才允许把本机标成已授权在线。现在不要改这个函数去跳过 enroll。
5. 负例：未登录、设备码为空、哈希对不上、设备封禁、账号没有有效密钥。五条都不得写成已上线。
6. 真机：父线在一台没有预先手绑的 Windows 上安装未签名实验包，登录测试账号，看槽位里是否出现本机哈希。没有这台机器的记录之前，本清单保持红。

## 伴随包

`tools/win-package-check/b2-companions-sha256.json` 仍是 `PENDING_PARENT_B2`。Windows CI 预期 `BLOCKED_PREBUILD`。不要把占位校验和改成绿。未签名包不是 3.0 通过。

## 回滚

这一项没有上线开关。如果父线以后提交了绑定改动，回滚就是把 `windows/main.js`、`windows/autologin.js`、`windows/license.js` 退回本清单写下的旧行为，并确认下载页仍写“现网 2.4.4 不会在登录后自动绑定本机”。不要重启好友服务，不要改 `server/friends/friends.html`。
