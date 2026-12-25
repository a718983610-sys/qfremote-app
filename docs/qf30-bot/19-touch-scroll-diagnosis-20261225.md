# 16:35 令：远程滑动不跟手——先定位（2026-12-25）

状态：**定位/诊断阶段，尚未修复，不是验收通过**。基线分支 `bot/qfr30-formal-acceptance-20261225`，
基线提交 `ad5cd536895db1676ca4055b613aa02598b3692a`。真机/手机网页端未测；以下为源码级定位。

## 1. 结论（按影响排序）

1. **Web 端只在 pointerup 发一次 scroll，根本没有任何 pointermove 滚动**
   - `server/webapp/app-5018ec7b.js:247-254 qfTouchGesture(start,end,last)` 只在抬手后计算总 `dy`；
     阈值 `MOVE_PX=12`；`|dy|>|dx|` 才 scroll，横向直接 `ignore`；`end.t-start.t>=500` 判 right；
     双击窗口 350ms；无惯性。
   - 同文件 `351-364`：只有 `pointerdown/pointerup/pointercancel/contextmenu` 监听；
     没有 `pointermove`。因此手指在屏上移动时**零个 move 发给服务端**，画面等抬手才变。
   - `349-350`：有 tap 能力时 `canvas.style.touchAction='none'`，阻止浏览器滚动抢手势，但也
     没有自己的实时滚动替代；不存在 `preventDefault` 抢手势的 bug，问题是“只抬手做事”。
2. **Android 原生页在 onVerticalDragEnd 才发唯一一个 scroll**
   - `android-app/lib/ui/product_native_page.dart:1406-1436`：`onVerticalDragUpdate` 只
     `_scroll += d.delta.dy` 累加；`onVerticalDragEnd` 才 `round().clamp` 一次发送。
     拖动过程中无事件，故跟手只能等松手。只支持竖向（`onVerticalDrag*`），横向无。
     无惯性。手势识别走 Flutter GestureDetector 的 tap/doubleTap/longPress/verticalDrag
     arena，需越过 Flutter 触摸 slop 才进入 drag；小步慢滑可能被 tap/longPress 吃掉。
   - `onTapUp` 走 tap、双击/长按（右键）与其他手势共用 arena，改造滚动时不能改坏这些识别。
3. **两个客户端都只有单发无队列：上一操作未回执，后续 move 被丢**
   - Web `app-5018ec7b.js:220-245 qfTouchClient.perform` 用 `busy` 布尔；未完成时
     `perform` 直接 `return null`。`qfAttachTouchControls` 只把它当 false，不排队/不合并。
   - Android `qf_native_touch5.dart:94-172 QfrTouchGate._busy`：`send()` 先
     `if (!canStart(action)) return null;`。拖动若每次 update 直接 `_action`，在上一
     host 回执返回前的事件会被丢掉；`_action` 还 setState feedback。
   - 服务端 `server/product-session/touch5-session.cjs:65-83`：`begin` 在 `active || busy.has(key) || pending...`
     即返回 null；`finish` 同样 busy 校验；每动作等 `execute` + host receipt 后才释放。
     即天生串行、4s deadline；没有 latest-wins 的滚动合并 path。任何“每次 pointermove
     就 await perform”的改法会大量 drop。
4. **服务端滚动契约只有整数 delta、只竖向**
   - `touch5-session.cjs:28-31` scroll 要求精确 `{x,y,delta}`：整数、非 0、|delta|≤1200；
     `web-touch-gestures.cjs:11-19` 是同一契约的 JS 复本；viewer `qfTouchGesture` 与它重复。
     无 `dx`/轴字段；`delta` 由 `-dy` round 得，小距离位移可 round 成 0 被吞；量化步长 1px。
   - `touch5-host.cjs:43-78` 只把 `data` 原样传给宿主 `perform(action,data,signal)`；仓库无真实宿主
     滚动实现/回执端，故本机无法验证宿主注入延迟。
5. **坐标/DPR**：Web 用 `clientX/rect.width`、Android 用 `localPosition/bounds.maxWidth` 归一化 0..1；
   `clientX` 已经是 CSS px，无显式 DPR 乘除错误；未做真机位移误差测量，不能排除实际缩放/边框
   AspectRatio 造成的偏差。**不是首要根因**；修复时要保留归一化合同并实测误差。
6. **队列/背压**：上述 `_busy` 单发丢事件是主因；另外输入队列与画面帧的旧帧背压会额外拖慢
   “看到变化”的时延（前一桥修复已做 fastStream 丢旧帧/关键帧重同步，但 touch5 的滚动
   不在该 lane 上）。需要分段量 `press_time → first_move_sent → server_received → host_ack →
   first_frame_change`，才知道其中各占多少。

## 2. 修复方向（下一轮执行，不把本文件当修复）

- Web：pointerdown 后马上进入移动跟踪（阈值降到约 2–3px，不只是 up 算总账）；pointermove
  累积**未发送的 pending 位移**，用**单飞+latest-wins 合并**（发送中不丢：只更新 pending，
  完成后若有 pending 用最新累积 delta 再发一次；抬手时 flush；不 await 每个 move）。
  支持横向：服务端 scroll payload 增可选 `dx`（或归一化设计），并把 web-touch-gestures /
  viewer 的 `qfTouchGesture` 合同一起更新；保留 tap/double/right 原有阈值与等待，但
  一旦超过滚动阈值就取消 tap/double/long 判定。抬手按速度做衰减惯性（用同一 pending 合并
  机制）。确保 `touch-action:none` 下不会浏览器滚动抢手势，也不因 preventDefault 阻断。
- Android：用可同时识别两轴且不先等大 slop 的输入方式（Listener 原始 pointer 事件或
  GestureDetector pan + 手动小阈值），垂直/水平都进入同一 coalesce pump；拖动中增量发
  scroll，不在 onVerticalDragEnd 才发；end 用 velocity 做惯性；保留 tap/doubleTap/longPress
  右键分支（超阈值立即取消后两者）；QfrTouchGate 增加服务端可接受的 latest-wins 队列/
  合并，不简单 await 每 update（否则 _busy 丢）；保留 host receipt 的 applied 判定与撤回检查。
- 服务端：`normalizeTouchPayload` 接受 `delta` + 可选 `dx`（范围整数±1200）并保留旧 payload
  兼容；测试覆盖小步慢滑、横竖、边界、无泄漏；`touch5-session` 对同绑定允许一个在途滚动并
  合并后续 pending（最旧回执不阻塞最新目标，但仍每个发送的 delta 都需回执后才提交）；或
  扩展新 scroll-step 动作类型保证隔离。不得放宽权限/host receipt，不把未回执的 scroll 当 applied。
- 打点：客户端记录 pointerdown / 首个 move 发送 / 每 move / pointerup；服务端记录收到、
  begin/finish、host execute 开始/结束、回执；画面记录对应 frame seq 时间。输出 event count、
  sent/dropped、first-frame delay、位移误差（按归一化比例换算 px）。本轮未取得真机数字。

## 3. 待实测矩阵（手机网页端 + 安卓，慢/快/小幅/大幅）

每组记：按下→首个 move 发送 ms、服务端收到 ms、宿主注入 ms、画面首帧变化 ms、事件数、
发送数、丢弃数、合并数、位移误差 px/% 。场景：慢滑小距离（例如 10–30px/s、总 20–40px）、
快滑（例如 800–1500px/s）、小幅度、大幅度、上/下/左/右、拖窗、选文字、双击、长按右键；
另测松手惯性距离/时间。**全部 NOT_RUN**（本轮无手机/安卓真机，Flutter 也非本机可跑）。

## 4. 本轮实际输出
仅本诊断文档；代码修改待下一轮按上述顺序落（先 Web 实时 pointermove + coalesce、再服务端
dx、再 Android），每次补单测并在同一分支提交。
