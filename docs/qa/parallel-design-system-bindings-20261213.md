# 三端整体重构辅助：S-132 设计令牌正本与真实绑定
基线 a7debea31d6a091a71b1efa9245a7e031d44ed8e；父线冻结，不直接改变集成头。
依据仓内 design-tokens/tokens.json v2（S-132 2026-11-18），不是将早期报告或 V8 候选色值当作终版。
实际读取 manifest 指定 qf-tokens-dfccb65a.css、HTML、生成 CSS/Dart、Windows shared.css。原 Windows 7 个明确映射漂移：浅/深主文字、浅/深次文字、浅链接、深链接下划线、深分割线。按正本修正，未修改正本、品牌、状态色或业务。
新增无依赖绑定检查，接入既有 check-design-tokens.mjs。每个主题独立、后定义覆盖、注释不命中，核 manifest/HTML、生成 CSS、活跃 Web CSS、Windows 明确映射、Dart 生成值。旧 Windows surface-0/1 与 BG 角色的历史别名有区别；仅以 BG0 映射页面底，surface1/BG1 保留原样，待专项视觉验收，不计入闭合。
源码纯函数在读取的真实基线与修正文本上执行：旧 7 处失败，新 0；五组故障注入均抓到（错深色、错资产、Dart 尺寸漂移、注释假通过、晚覆盖）。这不等于完整 Node CI、真实 Flutter/Electron/浏览器或逐页视觉通过。
下一步父线在非冻结候选运行 node tools/check-design-tokens.mjs、dart design-tokens/generate.dart --check、Windows 深浅主题和旧别名影响、全端主题/字号/布局/动效/错误态截图与真机；不将此前 PR 的局部修补视为整个重构完成。
