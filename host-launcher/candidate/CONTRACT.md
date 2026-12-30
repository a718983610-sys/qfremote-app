# 宿主 launcher 装配契约（round13 线4）

正式仍 0/8。全部隔离候选：未部署、未合 main、未 push、未碰用户
电脑、未真 Windows。补 round11 残余 5（安装器/自启/同包分发）与
round12 残余 1、2 的 launcher 侧接线（relay 装进组装、登记包呈递
调用点）；真 LEA/桥会话绑定、真机自启仍是残余，见 REPORT。

## 一条启动链（用户电脑，host-launcher.cjs）

```
登录 → 计划任务 QFRemoteHostLauncher
  → node host-launcher.cjs start --env-file <state>\host-launcher.env
      1. spawn qfr-host-agent.exe（round11）
         --key-file <state>\host-key.dpapi --lea-device <id>
         --enroll-out <state>\enroll.json --listen-tcp <loopback 端口>
      2. 等 enroll.json（启动前先删旧包，防轮换后读到旧钥包）
      3. pin 登记呈递：LEA 凭据钥签 transport（round12
         buildTransport）→ present 模块经已认证 LEA 会话送服务端
         gate；同 hostKey 已呈递过则跳过（pin-admin 拒覆盖登记，
         agent 每启重写 enroll 包、靠 hostKey 去重）
      4. 起 round12 forwarder（本机 TCP → agent；跨机通道 →
         relay），hello 核对设备+hostKey
      5. 守护 agent：退出退避重启（1s→30s）；重启后 agent 无
         grant，注入 fail-closed 直到用户重新弹窗允许；
         hostKey 变化则重建 forwarder 并重新呈递
```

轮换：`host-launcher.cjs rotate --env-file …` 停链 →
agent `--rotate-key` 产双签轮换包 → 呈递 → 重启链。切断式
（round11 口径）：换 pin 前 consent 必失败，不误放。

## 环境变量门（照 round10：齐才组装，缺则现状不变）

宿主侧必需（全有才组装；一个都没有 → null，CLI 退出 0 静默，
自启任务在未绑定机器上无害；有部分 → 启动抛错，不半装配）：

| 变量 | 说明 |
|---|---|
| `QFR_HOST_AGENT_EXE` | agent exe 绝对路径 |
| `QFR_HOST_LEA_DEVICE_ID` | 本机 LEA 设备 id |
| `QFR_HOST_STATE_DIR` | 状态目录绝对路径（钥/包/呈递记录/日志） |
| `QFR_HOST_RELAY_TCP` | 候选 relay 绑定 host:port；或注入 `channelFactory`（生产 LEA/桥会话腿，未接） |

宿主侧可选：

| 变量 | 说明 |
|---|---|
| `QFR_HOST_LOCAL_TCP_PORT` | agent/forwarder 回环端口，缺省探空闲端口 |
| `QFR_HOST_REMEMBER_MINUTES` | 仅设置时透传 agent；launcher 永不默认设（round11 待裁） |
| `QFR_HOST_LEA_KEY_FILE` + `QFR_HOST_PRESENT_MODULE` | 呈递腿：LEA 凭据 PKCS8 PEM（P-256、非组/他人可写）+ 导出 `present({bundle,transport})` 的模块；两者同有同无，或注入 `leaSignFn`+`presentPin` |
| `QFR_HOST_AGENT_WRAPPER` / `QFR_HOST_AGENT_PATH_PREFIX` | 测试缝（Wine），Windows 不设 |
| `QFR_HOST_AGENT_START_TIMEOUT_MS` | 等 enroll 包上限，默认 60s |

无呈递腿时链照常组装，但 `enrollment='unpresented'`、服务端无
pin、consent fail-closed，status 如实报，不冒称已登记。呈递失败
`enrollment='present-failed'`+日志，可 `retryPresent()` 或重启
重试，不静默吞。

本机腿用回环 TCP：round12 forwarder 只说 Unix socket/TCP、不说
命名管道，管道装配等 forwarder 补管道（残余）。回环 TCP 本机
暴露靠 agent grant 门兜底：没用户刚点允许，任何本机进程注入
不了（round11）。

## 服务端装配（host-relay-launcher.cjs）

relay 装配（全有才组装、缺则 null、部分抛错）：

| 变量 | 说明 |
|---|---|
| `QFR_HOST_RELAY_TCP_PORT` | 候选 TCP 绑定监听端口 |
| `QFR_HOST_RELAY_LEA_DEVICE_ID` | 本 relay 服务的单台设备 |
| `QFR_TOUCH_HOST_PINS_FILE` | round10 pins 文件 |
| `QFR_HOST_RELAY_TCP_HOST` | 可选，默认 `127.0.0.1` |

- 产出 `transport.request(frame)`，round10 host-injector 契约零
  改动，touch 组装把 socket transport 换成它即可（接线点已备，
  真组装替换未做，残余）。
- pins 文件每次 attach/request 重读：首登呈递、轮换换 pin 不用
  重启服务端；无 pin → request 抛错 fail-closed、attach 拒绝
  （forwarder 退避重试）；pin 变化 → 重建 relay（旧 grant 随旧
  钥死）。
- 单设备是候选 TCP 绑定的限制：forwarder 等 relay hello，裸
  TCP accept 分不清设备；多设备路由随真 LEA 会话绑定来（会话
  本身带设备 id）。候选 TCP 无自身鉴权，只许挂可信腿（默认
  回环），生产绑定是已认证 LEA/桥会话。

pin gate 装配：`QFR_TOUCH_HOST_PINS_FILE` +
`QFR_HOST_LEA_LEDGER_FILE`（JSON `{leaDeviceId: spki}`，每次呈递
重读）或注入 `ledgerLookup`（真 LEA 设备台账，未接）。LEA 会话
层以已认证会话的设备 id 调 `present({sessionDeviceId, bundle,
transport})`，绝不传客户端自报 id。

## 同包分发与自启（packaging/ + stage-package.cjs）

`stage-package.cjs --out <dir>` 打一个扁平安装目录：agent exe
（默认 round11 生产版；测试钩子版须 `--allow-test-agent` 且
manifest 标 `agentBuild:'test-hooks'`）、launcher、relay 装配、
round12 forwarder/relay/wire/pin-transport、round11 pin-admin、
验包脚本、自启脚本、env 模板，并写 `install-manifest.json`
（逐文件 sha256）。`verify-package.cjs --dir <dir>` 验清单齐、
哈希对、无清单外文件、生产包不带测试钩子 exe。Node 运行时由
客户端安装器同包带 `node.exe`（本候选不打包 Node 本体，残余）。

自启：计划任务 `QFRemoteHostLauncher`，登录触发（延迟 15s）、
当前用户交互会话、最低权限、失败重启 3 次、单实例。必须当前
用户：弹窗/SendInput 要交互桌面，DPAPI 钥是当前用户范围。
`install-autostart.ps1`（免管理员，注册前先跑 launcher `check`
防半配到登录才爆）/ `uninstall-autostart.ps1`（删任务停实例；
state 目录含钥文件由客户端卸载器显式删，防留一把没人能轮换
的已 pin 钥）。env 文件由绑定流程写
`%LOCALAPPDATA%\QFRemote\host\host-launcher.env`（模板
`host-launcher.env.example`），state 同目录。

升级：换安装目录文件 → 验包 → 重启任务；agent 钥与呈递记录在
state 目录不在安装目录，升级不丢钥、不重呈递。回滚同理换回
旧目录重启任务（pin 不变，consent 照常）。

## 口径不变

能不能操作只由 consent+upstreamPermits 派发前判定；launcher/
relay/forwarder 登记表只是转发过滤，grant 120 秒、挑战 15 秒、
回执透传不作判定门槛、断线不重放——全沿 round10/11/12，未动。
