# 并行辅助老蒋：共享布局和网页验收真实性（2026-12-13）
基线 `7bf3c26a2f7a3445ee1c8007ee21b1d9600b692f`。与 #4、#5 的已知修改路径不重叠；未获取老蒋未推送工作树。

- Apple：共享 PanelHeading 在辅助功能字号强制标题与操作纵排；常规字号仍按实际宽度择取横排/纵排，标题可完整换行。影响所有调用该组件的页面，包括设置、文件面板和会员等。保留原有功能、图标资产、主题和规则。
- Web：requirements-audit 单测不再用目录第一个匹配的 hash 脚本，而是读取 ASSETS.json 的 app.js 映射，并新增入口 HTML 只引用该脚本的断言。原三项需求断言完整保留。此为验收真实性改进，不声称浏览器抽屉运行验证通过。
- 核验：已静态读取基线确认 manifest 与入口一致；提交后需运行 node --test ./unit/requirements-audit.test.mjs（server/webapp/tests 下），完整 web 单测与实际浏览器抽屉点击回归。
- Apple 需 Xcode 编译，iPhone/iPad 窄宽、辅助功能大字号、VoiceOver、深浅主题验证；重点看复用 PanelHeading 的各页及 #5 工作台菜单。
- 不改任何发布门禁、不合 main、不部署、不签名；未执行 Swift 构建、完整 CI 或真机验收。
