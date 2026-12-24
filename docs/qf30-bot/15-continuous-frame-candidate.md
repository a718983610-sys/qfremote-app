# QFRemote 3.0 持续帧流、失效看门与权益候选（2026-12-24）

## 边界

- 应用正本基线：`bot/qf-bridge-deepcheck-20261223` @ `723eecb8924d17c607610fcd09bab8846f190c23`。
- 独立候选：`bot/qfr30-video-watchdog-20261224`，PR 目标为上述父线，不合 main。
- QFCore 核对：`feat/k-integration` @ `d98a9c859787edef3d0f9137dfb5c0d332025c48`，本轮未改内核。其 agent/controller 已有 H.264 编解码模块，但应用的 `server/gateway/src/bridge-adapter.mjs` 仍为 QUALIFICATION HOLD，不能擅自开启实际控制。
- 线上仍然 2.4.4（站长给定口径），3.0 正式验收 **0/8**。无实机、无发布、无签名、无部署。本候选是持续瓦片画面流，不是已联通 QFCore 原生 H.264。返回 `video:false`，`continuousFrames:true`，不得将二者混为一谈。

## 裁决及根因

| 项 | 负测先行的发现 | 候选处理 |
|---|---|---|
| 画面尺寸 | 90% 尺寸也被当关键帧；窄条、旧底图仍可能被标当前 | 精确尺寸、矩形边界、重叠按到达次序；完整覆盖才可用；普通旧 JPEG 遇改变的增量即不新鲜，需真实关键帧刷新 |
| 丢失、重排、停流 | 序号相同可复用；跳号后可沿用旧底图；没有首帧和停流失效 | 严格序号，缺口、分辨率改变、预算超额、失去首帧和持续停流时禁止旧帧冒充当前，等待关键帧；单调时钟；历史显式标记非当前 |
| 持续画面 | 订阅函数未接宿主 tile，状态即声称 video=true | `GET /session/:id/fast/stream` 持久 NDJSON；实际 tile 事件驱动，背压跳过，当前完整重绘配方按坐标序列提供；无截图轮询；客户端 Pillow 合成工具验证像素、哈希和覆盖。不是原生视频编码，不虚报 |
| 输入回执 | 一个动作先 legacy 注入又发送编号宿主执行请求，且 text/binary 两路重复；无明确 host 也可接受 | 快速仅编号请求一次，单线路发送；生成宿主独立操作 ID，拒绝未明确宿主的回执，发送只标 SENT_UNCONFIRMED；缺宿主真实回执不成功 |
| batch | 其他调用可穿插、最后一步超时仍成功 | 单一在途输入、顺序持有、精确前置帧序号、截止时间/取消/遇错停止、重复操作号拒绝 |
| 用户接管和退出 | 只阻止 auto=true 的动作；断流未释放 | 暂停全远控输入、释放本会话持有键和左键；关闭、撤权、过期、断流停止，不自动重放；重新建立需显式 open |
| 权益 | 签名票第一张即可锁不同设备；未主动请求时可继续旧 Pro | 当前票含 API key ID，服务端另查签名的短期权威快照；精确比对账号、设备 hash、API key ID、宿主 node、桥 token ID，必须属于绑定宿主；普通不写入快速通道，授权缺失 fail closed；每帧/操作、250ms 节拍重新核权 |
| 色彩 | 未新增 UI | 既有黑白灰 / Pro 黑金不动，五项静态门禁含禁蓝本地通过 |

## 权威接入的运行契约（仅父线授权后执行，未部署）

1. 父线先通过可信登录、API key 发放与被控端自证，生成仅服务端可写的绑定注册表。格式 `{"rows":[{"account":"<verified-account>","deviceId":"<verified-device-sha256>","keyId":"<active-api-key-id>","nodeId":"<verified-host-node>","tokenId":"<bound-bridge-token-id>"}]}`。这些是占位字段，不是生产数据。不能从客户端请求头或首次快速连接推断映射，不能让普通用户自写注册表。
2. 扩展服务配置 `QFR_FAST_BINDINGS_FILE`（上述注册表绝对路径）、`QFR_FAST_AUTHORITY_FILE`（私有共享文件绝对路径）。桥配置 `fastAuthorityFile` 指向同一文件。两个服务使用既有受保护的 `QFR_ENTITLEMENT_SECRET` 注入，不在源码、命令行、说明书或审计里写真实值。路径权限由父线验证，扩展独占写入，桥只读。默认未配置即拒绝快速通道，普通旧路由保留。
3. 扩展每 250ms 从真实 license-core 当前权益、API desk 当前激活状态及当前设备槽位/封禁读取并原子发布签名快照（仅有效绑定元数据，没有 API 秘密或设备 token）。签名域与票签名独立、快照有效期小于 1s。读不到、过期、签名错误、设备错、key 撤销或 Pro 无效都拒绝。该机制仍要求父线搭好可信映射来源，不能伪装成陌生人自动绑机通过。
4. 候选流：先按既有会话鉴权，拿当前签名权益票，显式 `POST /fast/open`，再 `GET /fast/stream`，响应 application/x-ndjson。单条 `type=frame` 包含全屏重绘的有序矩形，客户端按序解码 JPEG 并覆盖到 RGB 画布，使用 `tools/qfr-cohort/ai_tile_compositor.py` 可输出真实合成图。若只有快照能力，使用普通快照降级；不把兼容当原生 H.264。暂停/关闭/断流不恢复旧动作。真实宿主键鼠释放需查看执行回执，不以本地尝试释放冒充实际松键。
5. 部署清单仅列候选文件：桥 19 文件依赖闭包未变（本次修改 ai-fast-routes、bridge、fast-lane-gate、fast-session、frame-assembler、frame-plane、kvm）；扩展 license-core.js、server.js；product-session 的 ai-guide、api-key-desk、fast-lane-gate；测试/客户端工具不装到宿主服务。父线独立校验同 SHA、备份运行配置、权限及回滚，先隔离环境验证；不得仅覆盖桥而跳过扩展权威依赖，更不得从本 PR 直接部署生产。

## 验收底线

- Node 桥回归、CI 对应本地逻辑命令、静态门禁和 Python 像素合成夹具逐项跑；完整输出由父线复跑。长跑命令 `QFR_SOAK_MS=60000 node --test server/assistbridge/tests/video-soak.test.cjs`。
- 五段：loopback 测的是 HTTP 快速路由首响应、第一条 tile 流记录、虚拟宿主回执、权益退出后重新打开、60 秒实际循环；普通分别测快速拒绝/快照返回/夹具回执。**它不是相同真机网络的改前改后对照**；首段普通拒绝与 Pro open 不可比，恢复并非实际断网，回执不是被控端 OS 执行。没有中位/P95 的真机样本，不能写已经提速。父线必须补同条件真实三组（普通、有效 Pro、过期/撤权），至少五段计时及 60 秒、失败率。
- 未完成：QFCore 原生视频出口至外部 AI 的正式接线和资格验收；原生编码、自适应码率及真实持续画面体验；DPI/多屏真实可信布局；物理用户接管/系统权限；宿主真实回执、释放；陌生人自助绑定 registry 的正式来源；真机网络切换和连续操作。保留正式 0/8，不能把本地持续 tile 流或测试宿主当成发版依据。
