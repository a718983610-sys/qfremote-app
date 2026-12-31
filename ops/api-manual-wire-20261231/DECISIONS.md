# API 说明书接线定版（candidate/api-manual-wire-20261231）

基线 `candidate/merge-20261231` `770f35b4ab3e17eb966821bc57ce8ba3e61f47ce`。
正式验收 0/8。未合并 main，未部署，未动东京，未开生产开关。

## 正本

`night-20261230/api-manual/` 三件不在本环境，也没进这个仓库。
`server/ext/product-session/api-manual.cjs` 是 2026-12-31 按规格重建，`reconstructed: true`，版本 `20261231-rebuild`。不是父线原件。

放在这个目录的理由：自助密钥桌和 LEA 都在 Node 侧，这个目录已经管密钥桌。浏览器不另写一份。`server/webapp/api-manual.js` 只是指到这份文件的符号链接，给静态控制台在 `app-bb5c2b25.js` 之前加载，全局名 `QFManual`。

## 三套旧实现

- `server/webapp/entry-contract.js` `buildManual`：Node 里改调正本。浏览器若没有 `require`，返回 `MANUAL_CANONICAL_UNAVAILABLE`，不再自己组正文。
- `server/ext/lea/key-manual.js`：垫片。正文以前面的正本开头。后面的「传输附录」只保留已有接入示例（`/control/*`、`X-QFR-Control-Id`、换钥口号），让旧 LEA 回归还能对上真实端点名。附录不是第二份规格。旧警告句「密钥必须同说明书一起交付」已删。额度不再写「不限」；只有账上真有的有限数字才出现。
- `server/ext/product-session/api-key-desk.cjs` `manualFor`：只调正本。原先另附的三行 self-api-key 路由删掉。第二个参数若仍被传入，忽略，不会写进正文。
- `server/product-session/api-key-desk.cjs` `manualFor`：正本文本在前，原 curl 附录保留。`tests/bot-qf30-api-key-desk.test.cjs` 仍要匹配 `设备：` 和 `QFR_BASE`。附录是传输示例。
- `server/product-session/ai-guide.cjs`：不合并。它是快速通道权益指南，不是 API 密钥说明书。

19 条命令与 `entry-contract` 列表相同，与 `lea-core` `COMMANDS` 的键集合相同（书写顺序不同），每条的权限项等于 `permission-settings` `COMMAND_ITEM`。`screen.video` / `screen.snapshot` 仍只在权限表里，不在这 19 条命令里。

## 接口

`POST /api/lea/v1/keys` 原字段保留，另加 `manual`、`manualFile`、`fingerprint`、`version`、`reconstructed`、`mustDeliverTogether: true`。`msg` 改为原句「密钥必须同说明书交付」。
`GET /api/lea/v1/keys/{id}/manual` 仍只给本人；别人 404。响应没有 `key`。
`POST /api/lea/v1/permissions` 成功时 `stale: true`。
没有新造端点，没有新造鉴权头。

## 三端页面

网页控制台、Windows Electron、安卓 WebView 用同一页 `server/webapp`。
生成同屏有密钥和说明书，警告是原句，中英文模式都不改写这句。
复制密钥、复制说明书、下载说明书都在。文件名走 `manualFileName`；校验失败才退回不含用户输入的 `QFRemote-API说明书.md`。
「我已保存密钥 / 我已保存说明书 / 关闭」走 `confirmDelivery`。只确认一件时关闭被拦住，并写出 `MUST_DELIVER_TOGETHER` 和缺的那件。
`#ak-hide` 仍会把一次性明文从页面清掉（现有浏览器回归锁着这一点）。若说明书还没确认，清掉之后状态写成缺说明书，不算两件都保存。
可换钥的列表行都有「专属说明书」。权限保存且 `stale === true` 时文案含「说明书已过期，须重新下载。」

## 没做的

- Dart 镜像 `android-app/lib/services/api_manual.dart` 与正本逐值对齐。本环境没有 `dart` / `flutter`。未编译。
- 安卓入口：`onOpenApiKeys` 把 `$_startUrl#apikeys` 交给 `ShellWebPage`，`initialUrlRequest` 使用 `WebUri(widget.url)`，哈希不会在这一层被丢掉。没有真机或模拟器，没有实走。断点登记：未在设备上打开过这个页面。
- 没有额度权威表时正文不写数字、不写百分比。`planQuota` 未定版，没有编一个数。
