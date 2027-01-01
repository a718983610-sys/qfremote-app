# 服务端改动与父线对齐清单

这是候选补丁清单，不是部署记录。未连接生产、未部署、未合 main，未设置注销执行开关。现网字节、现网 host-ack 验签装配和真实宿主均未取得；按 Muse 的明确授权，现网三方对齐由父线在交付后完成。

## 基线和仓库内已知冲突

本候选从开工时取得的 `codex/video-stability-3.0` 头 `b7a1293b572952941ecb17786415091c6a7329dc` 建立。首次交卷前复核时，该来源分支已前进到 `53e877de8137a53789d55f8ffa308002d82e66cc`，其后两件为：

- `5243e96a`：API 重试绑定原作业、批次全部步骤先验证。
- `53e877de`：取消 opening 不发送多余 key-up；两个传输都完成关闭；关闭 Promise 幂等。

最终交卷前来源又前进到 `760d0a4c103b51f4e91c1e6b2808ea5b9459c461`，新增 5 件 Windows 服务安装/注册保留/真实退出、部分设备结果与本机注册核验、确认刷新测试、开机启动设置与显式退出选择修复。它们涉及 34 个文件（含 Windows main/package/安装件和 CI），没有移入本候选，也不计入本轮测试或修复。父线必须保留这些来源更新；不能用候选整树、旧 package 或安装件覆盖。原始提交和文件统计见 evidence/source-advance-20270101.txt。对该最终来源重做 merge-tree，仍只有下面这一处文本冲突；尚未执行合成树回归。

两件不算本次修复，也没有被悄悄整支合入候选。候选与该新来源的仓库内三方试合发生一个文本冲突：`server/assistbridge/src/kvm.js` 的 `close()`。`bridge.js` 和 `api-control-latency.test.cjs` 能文本自动合并，尚不等于行为回归通过。原始结果见 evidence/repository-three-way.txt。

`kvm.js` 应保留 `53e877de` 的 `close()` Promise 包装、`_closeOnce()`、取消 opening 的输入扫尾约束与双传输回收；本候选的 `_cursorListeners.clear()` 和 `cursor = null` 应只放进 `_closeOnce()` 执行一次。不能用本候选整文件替换新来源，更不能替换未知现网文件。合并后须实跑来源分支的 `close-transport.test.cjs`、`input-retry.test.cjs` 和本候选相关回归；本报告没有把未跑的这组整合结果写成通过。

## 逐文件核对

| 文件 | 候选改动意图 | 与现网可能冲突的点；部署前必须核对 |
| --- | --- | --- |
| `server/assistbridge/src/bridge.js` | 共用完整瓦片覆盖；异步快照合成；去掉画面年龄和健康诊断的否决；严格验证独立执行证据；令牌写入失败关闭未完成连接 | 现网 host-ack 验签入口、输入权限和原设备绑定；新来源的 opening/close 改动；现网已有降门补丁。不得把已部署验签器换成空装配或测试签发器 |
| `server/assistbridge/src/kvm.js` | cmd88 光标形状/隐藏状态；结构完整与安静等待分开；编号输入带会话/代次/序号；RTT 只作诊断；回收光标订阅 | 已知 `close()` 文本冲突；保留新来源关闭幂等和真实传输回收。保留现网 JPEG 质量、缩放和采集优化；cmd88 没有宿主 XY，不得编造位置 |
| `server/assistbridge/src/ai-fast-routes.js` | 静态重复不计新画面；独立光标消息；持续写背压请求降采集频率及恢复；取消内部回执队列时限；未确认批次返回 202 | 现网 rect-refs 格式、MCU 裁剪、每会话状态、流重订阅与 Pro 授权；只挑实际缺少的块，不能回退已部署视频优化 |
| `server/assistbridge/src/frame-plane.js` | 完整静态桌面不因时间失效；源序号与画面序号分开；重复字节不挤出历史 | 保留现网覆盖/几何/源序列缺口检查和预算。年龄只展示；真实缺块仍请求恢复，不能把残图冒充完整 |
| `server/assistbridge/src/frame-assembler.js` | `frameComplete` 表示像素覆盖；年龄另报 | 核对客户端对 `X-Bridge-Frame-Complete`、`X-Bridge-Stale` 的消费；返回旧观察时必须显示其年龄 |
| `server/assistbridge/src/snapshot-composite.js` | 从已有 base+delta 合成普通快照；会话缓存有界；一个异步 worker、一个在途任务；组件失败诚实返回 | 依赖布局与可用内存。为保留既有 JPEG 响应合同，输出是全分辨率、固定 q95 的再次 JPEG 编码，有额外有损压缩；不宣称字节无损。视频路径原 JPEG 不重编码。需要时才合成，不刷空图 |
| `server/assistbridge/src/snapshot-worker.js` | CPU 编解码离开输入/回执主事件循环 | Node worker_threads、入口文件和 jpeg-js 必须同包。缺失或启动失败为可重试错误；不能用空白图替代。worker 退出后可重建；会话关闭拒绝迟到结果 |
| `server/assistbridge/src/video-pacer.js` | 写阻塞持续至少 250ms 才请求改变采帧间隔；排空后分步恢复到 60 | 不改图像质量/分辨率/权限，不把短暂 write(false) 当慢网。`hostRateApplied:false` 表示尚无宿主应用速率证明；必须在真宿主上验证响应与 WAN 恢复 |
| `server/assistbridge/src/fast-session.js` | 缺少回执不自动松开按键或拖拽，不用内部观察时限丢弃排队输入；可查询未确认结果；批次按实际证明汇总，不用缺回执观察串行拖住后续派发 | 保留用户/API 取消、真实权限撤销和显式队列/批次时限。不能把 SENT_UNCONFIRMED 改成已执行，也不能自动重放不明结果 |
| `server/assistbridge/src/fast-lane-gate.js` | 验签和精确绑定继续执行；授权快照的年龄/时钟偏移只作诊断 | Pro 到期、密钥/账号/设备/令牌绑定、签名篡改和已收到的签名撤销仍应生效；授权材料损坏不能被当成有效授权。必须与下一行同字节 |
| `server/product-session/fast-lane-gate.js` | 与桥端同版合同 | 测试要求两份一致；不能只更新一份。核对现网 issuer/verifier 与签名域，V1 域和票据验证保留 |
| `server/assistbridge/src/ws-client.js` | 缺少 Pong 和 TCP 空闲只记诊断；实际 close/error、发送失败仍处理 | 保留 RFC6455 编解码、掩码、分片、接收 ping 的 pong、写入结果和授权。不能将已写但未确认的负载重发 |
| `server/ext/lea/lea-channel.js` | API 服务通道也不因缺 Pong 关闭仍可写的连接 | 保留服务账号认证拒绝、真实 socket 错误、显式 stop、待决作业的不明结果以及原设备/作业绑定。须保留 `5243e96a` 的 API 路由修复 |
| `server/assistbridge/src/tokens.js` | 损坏/外部已改写文件拒绝覆盖；fsync 后替换；发放/撤销写入失败回滚内存并抛错 | 现网状态格式和单写者约束；这是写前字节核对，不是跨进程原子 CAS。不得用测试台账覆盖生产台账，不因损坏踢掉已有有效连接 |
| `server/assistbridge/src/host-receipt.js` | 可选 V2 证据绑定序号和载荷摘要 | V1 原签名字节保持；V2 不能覆盖现网已验签格式。须由父线指定真实签发方、密钥登记与轮换，再做双向兼容测试 |
| `server/assistbridge/src/host-sender.js` | 可选 V2 请求/ACK；只有注入回调报告执行成功才签发执行结果 | 模拟注入回调不是真 Win32 SendInput。真实宿主组件、批准的密钥和实际执行计数未装配；不能把这个库直接称已部署宿主 |
| `server/assistbridge/src/video-service.js` | 把可选 V2 选项传入既有宿主发送器 | 启动装配必须显式提供批准的 verifier/signer；缺失时继续诚实显示未确认，不阻止正常操作 |
| `server/assistbridge/deps/package.json`、`package-lock.json` | 锁定可选 JPEG 合成库 `jpeg-js@0.4.4` | 与服务包离线打包并核 SHA256。测试 NODE_PATH 不能替代生产依赖装配；未装 codec 时完整原 JPEG 仍可用，需要合成时诚实报组件缺失 |

客户端另改 `integrations/qfremote-ai/sdk.js` 和新增 `canvas-renderer.js`。它们是经过实际 Chromium 测试的 SDK/参考渲染器，**不是三端正式入口已接通的证明**。没有修改 Windows/Android/Web 正式 UI 或入口资产。

独立内核仅改 `qfcore-controller/src/frame_codec.rs`：已完成帧的旧分块在分配前丢弃，按显示器保留有界水位；显式忘记显示器时清水位。需要从父线批准的实际内核源码/ABI 构建，不替换签过的现有二进制，也不改任何 license 冻结件。

## 批准后的建议顺序

1. 父线导出现网实际 code/deps/config 的只读字节和 SHA256，取得已部署的视频优化、host-ack 验签、降门补丁清单，与本候选开工基线和每个补丁做三方对齐。先处理上述仓库内已知冲突，再处理未知现网差异。
2. 在隔离环境备份原服务包、依赖锁定件、配置和状态文件的路径/模式/校验值；核对单写者。状态备份应受保护，不进入日志、Git 或测试夹具。正式版本号、下载清单和冻结 license 保持原字节。
3. 先装配服务端相互依赖的实际选件及其完整闭包，包含 worker 入口和锁定 codec；跑语法检查、启动加载、完整回归、权限即时开关、缺回执、坏状态、断开/重连和慢客户端测试。参考渲染器可先做隔离灰度验证；正式入口接线仍需批准的原生/网页运行时材料。
4. 只有真实宿主 OS 注入钩子、会话映射、密钥登记和验签装配齐备后，才验证独立执行回执。可选 V2 先与现网 V1 做兼容测试。未齐备继续显示未确认，不能上线测试签发器。
5. 取得 Muse 的生产部署批准后，按父线批准的小件和完整依赖包切换；观察输入、完整画面、原设备重连和资源，再推进客户端/宿主配套。当前候选没有生产部署批准，也没有执行这些操作。

## 回滚与冒烟

- 回滚单位是经过三方核对的小件及其依赖闭包；恢复上一份已核验代码和对应依赖，再按批准方式重启服务。不能恢复整份旧代码压掉现网新补丁。
- **不要为了代码回滚恢复旧凭据台账**，否则会丢失新发放/撤销状态。若状态格式不兼容须由父线制定独立的状态迁移/恢复步骤；本候选没有做不兼容格式迁移。
- 冒烟至少包括：普通用户快照；账号和密钥双 Pro 的通道询问；到期降快照/续费恢复；API 项目逐项关、开、一键全开即时生效；原设备身份与权限；缺回执未确认仍能操作；验证回执精确绑定；静态不刷画面/重复计费；区域恢复无拖影；缺 codec/worker 失败诚实可重试；中断/409 恢复；主动断开停止；慢网后恢复采集请求。
- 真机首帧/键鼠延迟、真实宿主执行、三端正式渲染、同电脑多人和真实 WAN 的长稳验收仍未完成。候选测试通过不改变正式 **0/8**，也不表示 QFRemote 3.0 已发布。
