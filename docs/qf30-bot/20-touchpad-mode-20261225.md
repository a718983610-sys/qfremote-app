# 16:54 令：远程触控板模式（网页 + 安卓）协议决定与实施阶段

状态：**协议层已落，页面/手势状态机未完成，真机未测，不是验收通过**。
分支 `bot/qfr30-formal-acceptance-20261225`，起点 `e46a2affc5f4813c8d227f64a8ada6824a997cf5`。
目标：远程页可切换“直接触控/触控板”；触控板开启时整屏当触控板，单指相对移指针、轻点左键、
双击、长按右键、双指滚轮（上下左右）、双指轻点右键、按住拖拽（down/move/up）松手松键；
Pro 快速与普通快照均可、状态明确、路径冲突不并存、断连重连恢复状态、误触防抖。

## 1. 决定与理由

- **新增 input 动作，不拿现有绝对 `tap/scroll` 假装相对鼠标**：
  - `move`：`{dx,dy}` 整数（|dx|,|dy|≤2000，不可同时为 0），相对位移；客户端应用灵敏度/累积后才发送。
  - `down` / `up`：空对象，左键按下/抬起；拖拽= down → 若干 move → up（以及断连/切模式/失权时必须补 up）。
  - 复用已有 `tap`（左键单击）/`double`（双击）/`right`（右键）/`scroll`（双指滚轮，已有可选 dx）。
  - 理由：主机必须按相对位移移动真实光标/拖拽；现有 x/y 是归一化绝对点，无法得到 1:1 相对位移。
- `touch5-session.cjs` scopes 新增 `move/down/up -> input`；`normalizeTouchPayload` 校验上述精确
  形状（不接受 x/y/button 等多余字段；下/抬不带参）。`QfrTouchAction` Dart 枚举同加
  `move, down, up`（权限 switch 走 `_ => input` 默认）。Web `qfTouchClient` scopes 同加三动作。
- 既有 scroll payload 的 `delta`/`dx` 保持上一提交规则（±1200 整数，dx=0 时省略保持旧签名字节）。
- 后续 UI 决策（待实现）：触控板开关默认关闭（保持现有直接触控/滑动），显示当前模式；切换时
  清所有触摸/滚动/惯性状态，并在拖拽中切走时先发 `up`；断连/失权重置并永远 `up`，重连不
  自动重新按下。单指 1:1 用 coalesced `move`（pending 最新累计，单飞不丢 latest），灵敏度
  settings 可调（默认 1.0，建议 0.5–2.0）；按下→移动阈值约 3px/80ms 防误触，轻点/双击/
  长按用时间窗区分；双指平均位移 → `scroll`（`delta` 上下、`dx` 左右），双指不触发 tap；
  双指轻点 → `right`；拖拽用 hold/click-drag 进入 `down`，松手无条件 `up`。
- 宿主端真实 `perform('move'|'down'|'up')` 与真机效果不在本仓库当前可见范围；没有实现和
  回执前不能对外称触控板功能可用。普通快照桥与 Pro fast 都使用同一 touch5 权限/回执判定，
  本协议不绑定 fast lane，避免 Pro 之外被误限。

## 2. 本轮实际改动

- `server/product-session/touch5-session.cjs`：新增 scopes 与 payload 校验。
- `android-app/lib/app/session/qf_native_touch5.dart`：枚举加 move/down/up。
- `server/webapp/app-0be55267.js`（由 bump-version 重命名）`qfTouchClient` scopes 同加三动作。
- `tests/qf-touch-scroll-dx.test.cjs`：新增 move/down/up 正负校验和 viewer scopes 断言。
- 实跑：`node --test tests/qf-touch-scroll-dx.test.cjs tests/bot-qf30-touch5.test.cjs
  server/product-session/touch5-session.test.cjs` → **11 tests / 11 pass / 0 fail**（本地隔离）。
- **未完成**：触控板开关 UI、状态展示、上述手势状态机、灵敏度、拖拽 down/up 流程、断连恢复、
  防误触、真实宿主 perform 注入及回执、网页/安卓真机矩阵（点击/双击/长按/双指滚/拖拽）全部
  待做；不能当 8/8 或触控板验收通过。
