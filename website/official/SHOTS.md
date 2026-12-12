# 官网 17 图位登记（2026-12-13 补拍轮）

已入位 17/17：H-01、H-02、H-03、H-04、H-05、F-01、F-02、F-03、T-01、T-02、T-03、T-04、T-05、T-06、T-07、T-08、D-01。
图在 assets/shots/，图注标明示例数据 / staging。

## 路线与口径（不许假图顶替）

- 路线A（首轮 4 位）：本地隔离 staging，server/webapp 3.0 真实代码渲染＋示例数据（示例用户/示例设备），Playwright 2560x1920。H-04/H-05/F-02/T-08。
- 路线B（本轮远程会话 H-01/F-01/T-01/T-05）：本地隔离 staging 真会话截 3.0 网页版。会话框/顶栏/底栏/抽屉/徽标均为 webapp 真实代码，会话经 presence 预检→中继宣告选址→引擎帧绑定→哨兵判活走到「已连接」；引擎帧为 staging 契约实现（#Desk 画布＋#deskstatus＋connectDesktop/go 形态切换），远程画面为本地隔离桌面场景图（示例工作文档/看板），终端形态的命令在 staging 受限环境真实执行（echo/ls/cat）并回显。图注标「staging 会话，示例数据」。
- 路线C（本轮 Windows H-02/T-06/D-01/T-04）：windows/ Electron 真实 HTML 界面本地渲染（devices.html 浅/深双主题、force-update.html 更新就绪/下载失败恢复两态），preload 桥以示例设备/示例版本数据供数。非 Windows 真机实装截图，图注标「示例数据」。
- 路线D（本轮 T-02/T-03）：webapp 真实代码渲染。T-02 为「我的」页本机助手已链接态（桌面端 qfLea 桥示例数据）；T-03 为 API 密钥页，密钥只露脱敏前缀（qfk_demo••••••••），无明文。
- F-03 多端：三张真渲染拼图（远程会话＋Windows 客户端＋Web 控制台），图内与图注均标明拼图与示例数据；Android 位补齐后应换三端同框实拍。

## Android 2 位（2026-12-13 补齐）

- H-03/T-07：CI android-shots run 49022790575 模拟器（Pixel 6/API34）实拍。H-03=02-console-login（3.0.0 dev 包真实登录页）；T-07=07-dark-theme（深色启动页 v3.0）。取包脚本 .github/scripts/fetch-prod-apk.sh 此前缺失致 run 49022221923 exit 127，已自 74b7065 快照恢复并实证取包步成功（唯一候选 QFRemote-v3.0.0-dev-5fbba7f-apk，版本/包名校验过）。
- 注意：该 run 模拟器步整体结论为失败——看护断言 session_clicks=0（期望1），夹具会话页落入 Chrome 欢迎页（03/08b 图），看护未点。截图产物正常上传，H-03/T-07 两图经逐张验看为真实 Android 界面后入位；看护断言失败另行登记，不冒充通过。F-03 拼图仍为三图拼图，未升级。

## 附带修复（补拍实测发现，随本分支）

- server/webapp/session-*.css：会话背板/帧 z-index 0/1 低于壳层（侧栏 50/顶栏 60000/底栏 50000），桌面宽会话画面被侧栏顶栏遮挡；改为背板 61000/帧 62000（仍低于会话层 80000 浮层）。已跑 bump-version 改 hash 名（session-a446f203.css）并同步 ASSETS.json/index.html。
- 同文件两处注释内 `--surface-*/`、`--ease-*/` 的 `*/` 提前终止注释，吞掉紧随的 `--glass-bg` 等声明（顶栏/底栏玻璃底透明、黑字压黑底不可见）；已改注释写法恢复。

- 2026-12-13 04:26 CST 手动触发 android-shots（run 49022221923）失败：工作流引用缺失脚本 .github/scripts/fetch-prod-apk.sh（exit 127），未进模拟器。H-03/T-07 仍待修工作流或真机补拍，图位维持 15/17。
