# QFRemote 并行审查登记（2027-01-02）

正式 2/8（一、七门过），本登记不自称任何一门通过。站长 2027-01-02 15:02 批准在
分支 candidate/parallel-review-20270102（基线 bda462ad）登记以下两件结论到 docs/qa/；
不合 main、不部署、不改冻结件/版号/下载清单。

## 噜噜 2027-01-02 13:34 复审口径

- 首屏：欢迎页改中文未接入文案（「欢迎安装QFRemote。此版本尚未接入账号与设备服务，
  安装后不会显示你的设备。」）；只读页标题改「设备服务状态｜尚未接入」；刷新按钮
  若仅刷新本页标「刷新本页」，不暗示会解决设备未接入。改后仅核对应新版截图的
  普通用户理解，不重跑装机。
- 脱敏五类暴露：隔离设备编号、模拟器 MAC 送审副本使用一致的匿名编号；Muse 邮箱
  变体删除或改角色名；CI runner 标识默认移除，用固定提交和运行编号追溯；公开仓库
  所有者名仅确有溯源必要时保留在受限索引，不在截图正文重复。私钥、令牌零命中只是
  扫描结果，不等于无泄漏认证；只交核准的脱敏副本及其独立摘要，原件受限保留原摘要，
  不夹带映射表、不整目录打包。

---

# QFRemote 普通用户首屏理解审查（2717efc6 包）

日期：2027-01-02。正式 2/8，本报告不自称任何一门通过，只判首屏文案会不会让普通用户误解。
方法：只看已有截图，不重拍、不数像素、不运行候选代码、不改原件、不推分支。未碰用户电脑前台。未撞见注入（injection-samples/ 为空）。

## 看过的图清单

| 图 | 路径 | SHA-256 | 说明 |
|---|---|---|---|
| 安装器欢迎页 | ~/workspace/qfremote/gate26-merge-20270102/evidence/shots/win-02-welcome.png | 909549d4ae93aec33649ba5cc4dc270af4dbe6a6e0a2ef7fa7099f76f40ebace | 1440×900，安装器窗口居中 |
| 安装完成页（辅助对照） | ~/workspace/qfremote/gate26-merge-20270102/evidence/shots/win-05-after-install.png | 9d7a4ac86e447ab1b900d4c2efb35045c7b014f8144a0a765c04804d23ea170e | 「Installation Complete」 |
| 安装后只读首屏 | ~/workspace/qfremote/gate26-winfirst-20270102/evidence/shots/win-first-window-t1.png | cd9641ced407dfb26cff98cb6994ff37c27c10e57a5eae78cec733c60773d913 | 980×720，窗口图；同目录 run-53243855327 下 t1/t2/nogpu 三张同哈希，系同一画面，不重复计 |

包身份依据：gate26-continue-20270102/REPORT.md 与 gate26-winfirst-20270102 证据 package.txt 登记截图认 2717efc6… 包（QFRemote-Setup-v3.0.0.exe，SHA-256 2717efc67babc7bda8ce8e1ad4fae25977c463f0b7663ebca07fd616efd2692b）。

## 逐图判断（普通用户视角）

### 1. 安装器欢迎页 win-02-welcome.png（窗口右侧正文区）
画面文案（英文）：「Welcome to QFRemote Setup」「QFRemote is the desktop controller for the QFRemote service.」「Click Next to install. Setup needs one administrator approval (a standard system prompt), then no further manual steps and no restart. A QFRemote shortcut will be placed on your desktop.」按钮 Next / Cancel。
判断：**会建立错误预期。**
- 全英文，中文普通用户多半跳读，只认 Next 一路点。没有任何一句提示「本版本尚未接入账号与设备服务、装完也不能登录/连设备」。
- 「desktop controller for the QFRemote service」+「no further manual steps」在普通用户理解里等于：装完即能用、服务是通的。装完打开却看到未接入，用户第一反应会是「我装错了/没装好/要重装」，而不是「这版本本来就没接」。
- 这是全流程里唯一能在安装前先说清的机会，现在没说。

### 2. 安装完成页 win-05-after-install.png（窗口顶部）
「Installation Complete / Setup was completed successfully.」判断：只说安装成功，不提服务未接入，与欢迎页叠加，强化「一切就绪」预期。单独看不算误导，但不纠正前面的预期。

### 3. 安装后只读首屏 win-first-window-t1.png
画面自上而下：标题栏「QFRemote · 我的设备」；顶栏 QFRemote 标志＋右上「只读模式」胶囊；大标题「我的设备」＋右上「刷新设备」按钮；卡片中央盾牌锁图标＋粗体「本版本尚未接入账号与设备服务」＋副文「没有核对设备，也没有连接。本版本不能通过刷新解决，可复制官网地址核对 Windows 发布状态。」；下方大段官网反馈/截图脱敏说明、官网帮助地址输入框、「复制官网帮助地址」按钮，底部文字在截图下沿被截断（下半屏内容本图看不到，不判）。
判断：**核心句清楚，但周边元素有歧义，普通用户仍可能误判。**
- 清楚的部分：中央粗体「本版本尚未接入账号与设备服务」＋「没有核对设备，也没有连接」是明确否定；全屏没有登录框、没有账号、没有设备列表、没有「连接」按钮。认真读中央文案的用户不会认为能登录、能连设备。这一层无歧义。
- 歧义一（右上「刷新设备」按钮）：按钮看起来可点（浅灰底、深色字，不像禁用态），与副文「不能通过刷新解决」直接打架。普通用户看到「我的设备」空空如也＋一个刷新按钮，必然先点刷新、反复点，以为设备没加载出来。文案说别刷，按钮却在招手，按钮赢。
- 歧义二（顶栏右上「只读模式」＋标题「我的设备」）：「只读模式」对普通用户最自然的理解是「能看不能控」——即已连上、能看设备画面，只是不能操作；再叠加标题「我的设备」，会以为设备已经在自己名下、只是当前只读。这与真实状态（账号设备服务根本没接入、什么都没连）不是一回事。中央否定句能纠正，但要用户读到卡片中部才纠正，顶栏先给了相反的第一印象。
- 歧义三（卡片下半大段帮助/脱敏文字）：反馈表单、截图脱敏、官网地址占了卡片大半面积，视觉权重压过「未接入」本身。普通用户扫一眼容易抓到「去官网/复制地址」当下一步，以为去官网处理一下就能开通，而不是理解「本版本就是不能用」。

## 结论

**有歧义，不结项。** 中央否定句本身合格——不会让读完的用户误认为已接通、能登录、能连设备；但欢迎页的英文「装完无须再操作」承诺、首屏「我的设备＋只读模式＋可点的刷新设备」三处，会让普通用户在读到否定句之前（或不读长文时）误判为「已装好、设备在、刷新一下/只读看看就行」，并把未接入归因于自己安装或网络问题。歧义位置即上列三处截图区域。

## 具体文案建议（改哪、改成什么）

1. 安装器欢迎页（win-02-welcome.png 右侧正文区）：改中文并加一句未接入声明。建议正文：「欢迎安装 QFRemote。注意：本版本尚未接入账号与设备服务，安装后暂时不能登录、不能连接设备。点击『下一步』安装，安装需要一次管理员确认，无需重启，桌面会生成快捷方式。」
2. 首屏顶栏（win-first-window-t1.png 右上胶囊）：「只读模式」改为「未接入服务」或「服务未开通」；标题栏与大标题「我的设备」在未接入状态下改为「QFRemote」/「服务尚未开通」，避免暗示设备已归属。
3. 首屏右上按钮（同图「刷新设备」）：未接入状态下直接隐藏；若保留必须置灰禁用并改字「刷新（本版本不可用）」。不要出现「文案说刷新没用、按钮却可点」。
4. 首屏卡片中央（同图粗体下副文）：保留现否定句，补一句直白结论前置：「现在不能登录，也不能连接任何设备，这不是安装或网络问题，无需重装。」把用户最可能的误判当场堵掉。
5. 卡片下半帮助区（同图反馈/脱敏大段文字）：未接入首屏只留一行「查看发布状态：复制官网地址」＋地址与复制按钮；截图脱敏等长说明移出首屏（放官网帮助页），让「未接入」成为全屏唯一主信息。

以上为文案建议，未改任何原件；改不改、怎么改由父线/噜噜定。改后需新截图复核本项（不在本线范围）。

## 还剩什么
- 本项歧义待改文案后新图复核；正式仍 2/8，其余门与本报告无关。
- 首屏截图下沿文字被截断，卡片下半屏以下内容未审；若下半屏另有登录/连接入口，结论需重开（现有可见部分无此类入口）。

---

# 新增证据脱敏复核报告（2027-01-02）

正式 2/8（一、七门过），本报告不自称任何一门通过。只核当日新增拟送审副本，
不改原件、不推分支、未碰用户电脑前台。无注入样本（injection-samples/ 空）。

## 范围与方法

- 盘点：`~/workspace/qfremote/*20270102/` 实存 18 个目录（含复核期间新落的
  gate26-firstscreen-review-20270102）。任务书点名的 8 个全在内，其余 10 个
  当日新增一并核，不重复整理已核旧副本。
- 「拟送审副本」口径：各目录的 REPORT.md、evidence/、脚本与 CI 产物文本件。
  `wt/`、`app-wt/`、`qfcore-wt/`、`wineprefix/` 是施工工作树/运行环境，
  不算送审副本，单列一节警告（整目录打包会带上它们，见文末）。
- 方法：文本件全量模式扫（邮箱、私钥头、JWT、Bearer、GitHub/AWS 令牌形、
  手机号形、MAC、IPv4、UUID、secret 赋值、Cookie 头）＋已知私人标识定点查
  （只记命中类型与位置，不回显值）；截图抽看代表图＋全部图片元数据扫；
  可追溯性实算哈希核对。二进制 EXE 本体未做字符串深扫（见残余）。

## 核过目录清单（副本件数 / 工作树件数）

| 目录 | 副本 | 工作树 | 结论 |
|---|---|---|---|
| gate5-governance-signoff-20270102 | 1 | 2134 | 干净 |
| gate8-qfcore-bridge-20270102 | 3 | 2138 | 干净（可追溯性弱，见下） |
| gate8-fullchain-20270102 | 2 | 2466 | 干净 |
| gate6-android-shots-20270102 | 1 | 2149 | 干净 |
| gate2-ledger-fix-20270102 | 2 | 2149 | 干净 |
| gate1-authz-20270102 | 105 | 2125 | 有 2 类低风险项（E1、E3） |
| gate1-closure-20270102 | 110 | 2113 | 有 3 类低风险项（E1、E2、E3） |
| gate4-mailbox-readback-20270102 | 6 | 2112 | 有 1 类（E4，授权测试箱） |
| gate1-positive-20270102 | 103 | 2109 | 同 E1、E3 |
| gate1-revoke-20270102 | 6 | 2108 | 干净 |
| gate3-loginbind-witness-20270102 | 2 | 0 | 干净（报告自陈旧原件未脱敏、未入树，与本核一致） |
| gate26-android-fix-20270102 | 24 | 2149 | 干净（logcat 误报已排除） |
| gate26-continue-20270102 | 83 | 0 | 干净 |
| gate26-merge-20270102 | 86 | 3124 | 干净 |
| gate26-web-shots-20270102 | 1 | 0 | 干净 |
| gate26-winfirst-20270102 | 20 | 2151 | 干净（E5 为 CI runner 标识） |
| gate26-firstscreen-review-20270102 | 1 | 0 | 干净 |
| ci-red-windows-20270102 | 1 | 0 | 干净 |

## 逐件结论要点

- **私钥/令牌原文：副本内零命中。** 私钥头、JWT、Bearer、GitHub/AWS 令牌形、
  secret 赋值、Cookie 头在全部副本中均无命中。gate8 两件只记字段名、长度、
  `<redacted>` 与公钥/证书 pin，未见令牌原文；gate4 脚本只引用环境注入开关。
- **私人账号/真实邮箱：无站长私人账号与私人邮箱。** 已知私人标识定点查在
  副本中仅命中 E2（公开仓库所有者名）与 E4（Muse 自有邮箱）。
  邮箱形命中 666 处经域名分类全为误报：`.so` 库文件名、模拟器 ranchu、
  应用包名形，无真实邮箱域名。
- **账号匿名化成立：** gate1 三轮账号只用 A/B/C 标签＋用户名 SHA-256
  （preset.json、index.json 实见），登录表单截图账号/密码框为空占位，
  UI 文本无填充值；设备名只用尾号短名（如「设备 4aec」式）。
- **截图：** 副本图片 81 张，元数据仅 sRGB 标记，无 EXIF/文本块。
  抽看登录页、登录后设备页、B 账号空设备页、安卓夹具页、Windows 渲染页、
  装前桌面图：无私人账号、邮箱、真机画面；例外 E1、E5。
- **误报已排除（不算暴露）：** logcat 中手机号形 33 处为时区/时间戳数字串；
  公网 IP 形为版本号（142.x 浏览器版、3.0.0.0、255 掩码）；MAC 91 处为
  模拟器本地管理地址（02:15:b2 / 02:00:00 前缀），非真机 MAC，但属 E3。

## 暴露清单（只报位置与类型，不复述值；均未擅自改原件）

- **E1 完整隔离设备编号（低）**：gate1-authz / gate1-closure / gate1-positive
  各 evidence/ui-02-a-after-texts.txt、ui-02-a-after.xml、
  ui-03-logout-a-pre-texts.txt/.xml、ui-08-recovered-after-texts.txt/.xml
  （每轮 7 件 9 处）及 02-a-after-login.png、08-recovered-after-login.png
  画面内，显示完整 `qfd_` 设备编号（32 位十六进制）。是隔离栈生成的测试
  设备编号、非私人真机标识，且报告正文只用截断式；但与各轮报告「设备 id
  只记 SHA-256/截断」的自陈不完全一致。送审若按「设备标识不露」严口径，
  需父线决定：接受为匿名编号，或对这几件做遮罩副本（原件不动）。
- **E2 公开仓库所有者名（低）**：gate1-closure-20270102/evidence/
  android-run-baseline-*.json、android-run-closure-*.json、
  gate1-run-53239399388.json 各第 1 行含 GitHub 仓库全名（所有者段为站长
  公开 GitHub 账号名）。属公开标识、非私人账号凭据；严口径可只留 run 号。
- **E3 模拟器 MAC 与 UUID（低）**：gate1 三轮 evidence/logcat-full.txt 及
  gate26 安卓 logcat 内含模拟器 MAC（本地管理前缀）与大量 UUID
  （会话/组件标识形）。均为 CI 模拟器生成、无私人设备对应关系；
  若 logcat 全文送审，建议父线知悉这一类标识随全文走。
- **E4 Muse 自有邮箱变体地址（授权测试箱）**：gate4-mailbox-readback-20270102
  REPORT.md:22、run-readback.cjs:12、evidence/relay-payload.json:2、
  evidence/phase1.json:4，共 5 处。非站长私人邮箱，是本轮授权的非生产
  测试箱地址，报告已明示；但它是真实可达地址，送审文本若要零邮箱，
  这 4 件需改记为「授权测试箱（地址另册）」。
- **E5 CI runner 标识（低）**：gate26-winfirst-20270102/evidence/shots/
  win-desktop-before-install.png 画面含 GitHub 托管 runner 的
  orchestration/trace 标识，evidence/run-53243855327/…/whoami.txt 含
  runner 主机名/账号名。均为一次性 CI 环境标识，非私人设备。

## 可追溯性核对（匿名编号、固定头、包摘要 → 原件）

- gate1-authz：index.json 登记 10 件关键原件，实算 SHA-256 与 evidence/
  逐件一致（10/10）；witnessHead、CI run、APK SHA 与 evidence/head.txt、
  apk-sha256.txt、REPORT.md 三处一致；账号/设备只以 SHA-256 与截断号
  登记，可回溯原件而不露原值（E1 除外）。
- gate1-closure：index.json 21 件实算一致（21/21）；head、run、APK SHA
  与 REPORT.md 一致。
- gate26-android-fix：MANIFEST-53241436750.sha256 15 件实算一致（15/15）。
- gate26-merge：evidence/ci-artifact 安装包实算 SHA-256 与 REPORT.md
  登记的 2717efc6… 全值一致；gate26-continue 三包分账与 gate2 账目订正
  互相引用、SHA 截断号可对回各包 SHA256SUMS。
- gate26-winfirst：首屏图实算 SHA-256 与 REPORT.md 登记一致（cd9641ce…）。
- gate4：feedback.jsonl、feedback-ledger.jsonl 实算 SHA-256 与 REPORT.md
  登记一致；反馈编号在表单响应、落盘、台账、relay payload 四处同号
  （UUID 匿名编号，可追溯）。
- 固定头：gate5（70ce5b4…）、gate6（bda462ad…）、gate2（2cd4eace…）
  报告登记头与各自 wt HEAD 实测一致；gate8-fullchain qfcore-wt HEAD
  3292830b… 与两件 gate8 证据日志内二进制 commit 一致；gate1-authz wt
  HEAD 为索引提交、见证头另在 index.json 登记，链条完整。
- 弱项：gate8-qfcore-bridge 副本只有 3 件日志摘录、无 REPORT/索引，
  只能靠日志内 commit 号回溯；gate4 报告只登记基线头、未登记本线头
  （wt HEAD 实测 cf650e28…，报告未写）。两处不影响脱敏，建议父线登记时补。

## 工作树警告（不算副本，但整目录打包会带上）

各 wt/ 是完整仓库工作树，内含仓库历史文档中的站长账号标识、东京服务器
IP（docs/qf30-bot 旧文档 1 处/树）、测试夹具私钥
（server/assistbridge/tests/fixtures/key.pem 及两处测试代码内嵌私钥头）、
测试用 Bearer/JWT 形字符串（gate4 wt 测试件、gate8 qfcore-wt 诊断测试）。
均为仓库既有内容/测试夹具、非本轮新增秘密，但**送审打包必须只取副本
（REPORT+evidence），不得整目录打包**，否则上述内容随包外发。
gate26-merge 的 wineprefix/（约 1.8GB 运行环境）同理不得入包。

## 残余

- EXE 本体（gate26-continue/merge 共 6 件约 173MB/件）未做字符串深扫，
  只核了 SHA 登记一致；其内容为 CI 构建产物，如需深扫另派。
- 截图只抽看代表图（每组登录/登录后/空态各一），未逐张 OCR（本机无
  OCR）；同组其余图与 UI 文本/XML 模式扫结果一致，风险低。
- E1–E5 是否接受、是否做遮罩副本，等父线定夺；本线未改任何原件。
