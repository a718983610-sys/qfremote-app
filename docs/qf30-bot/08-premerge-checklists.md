# 合入前检查清单（第八批，只检查，不部署）

这三份单子是合入父线之前要逐条勾的。本分支没有部署，没有勾过任何一条。

## 反馈表单独立部署前

1. 打开 `server/product-session/feedback.cjs` 和官网 `/help/#contact`。确认页面没有真实邮箱。
2. 确认官网表单不能提交，或提交后只得到“未开放”，不会显示已送达。
3. 用一笔测试提交核对：服务器回执编号、收件记录、页面文案三者一致。对不上就停。
4. 超时、重复提交、确认没收到，页面都不得显示已送达。
5. 独立进程的监听地址、鉴权和日志路径由父线填写。本清单不写密钥。
6. 没做完 1–4，不准把表单接进生产。

## 注销 15 天接生产前

1. 读 `server/ext/account-selfservice-core.js` 的 `COOLING_MS_DEFAULT`。现在是 15 天，只作用于新申请。已经落盘的 `executeAfter` 不要改。
2. 确认 `executeDue` 在 `QFEXT_ACCOUNT_DELETE_EXECUTE` 不是 `1` 时不会删除账号。缺适配器必须是 `NOT_RUN`，不能报已删除。登录钩子只附加 `deletionPending`，不改 allow。
3. 备份 `/opt/qfremote-ext/data/account-selfservice.json` 之后，父线才可以在专用测试账号上打开执行开关。不要用真实用户。
4. 用专用普通测试账号走：申请、冷静期内撤销、到期执行、同身份再注册。
5. 核对不会删到别的账号，也不会改 `server/friends/friends.html`。
6. 帮助页必须继续写“删除执行默认关闭，现网尚未生效”。不准写成打开帮助页就会开始注销。

## 安卓多会话合入前

口径：上限内可以多台，超过只退出最旧的一台。

1. 规则在 `server/product-session/session-admission.cjs`，安卓同口径在 `android-app/lib/app/session/qfr_session_admission.dart`。负测是 `server/product-session/session-admission.test.cjs`。
2. 普通入口 `product_native_page.dart` 仍是单视图，没有多会话表，所以还没有在登录时调用这个函数。不能写成安卓已经会踢掉另一台设备。
3. 父线接到多会话表之后：第 N+1 次只退最旧一台，不退当前这一台，也不把其余会话一次清掉。真机多台不在本清单里冒充已经测过。
4. 这不是设备绑定删除。Pro 到期后多出来的绑定仍是暂停，不删除。
