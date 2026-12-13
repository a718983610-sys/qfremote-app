# 隐私锁 11 道门 · 代码/测试层台账（2026-12-13 补改线5）

口径：本表只登记代码/测试层证据，不核销任何技术门；正式台账仍以裁决核销为准。
PL-P2 进机扫码（站长本人微信扫码）本线未碰、未执行，登记 NOT_RUN。

| 门 | 代码/测试层状态 | 证据（本树实跑 2026-12-13） |
|---|---|---|
| GATE-01 基线记录 | PASS_SCOPED_RECORD（既有） | 既有台账 1/11 |
| GATE-02 隔离基线 | 代码层可跑，真机基线 NOT_RUN | windows/test/lock-v2-state-test.js PASS 18 |
| GATE-03 状态机/事务 | 测试层通过 | lock-v2-state PASS 18；server/friends/test-lock-state.js 59 passed |
| GATE-04 密码保险库 | 测试层通过 | lock-v2-password PASS；5 次失败/过期/撤销在 password-vault.js |
| GATE-05 IPC 硬超时 | 测试层通过 | lock-v2-ipc PASS 7 |
| GATE-06 协调层/故障保护 | 测试层通过 | lock-v2-coordinator PASS 19；lock-v2-fault-injection PASS 13 |
| GATE-07 救援通道 | NOT_RUN（须真机/扫码） | PL-P2 进机扫码未执行，不冒充 |
| GATE-08 输入隔离健康 | 测试层通过，真机 NOT_RUN | lock-v2-input-health PASS 15 |
| GATE-09 服务端桥/信封 | 测试层通过 | test-lock-bridge 66、envelope 18、opstore-b 19、p3c 80、p3e 35、p3f 全过 |
| GATE-10 旧组件退役 | 测试层通过 | lock-v2-retirement pass:true；lock-v2-8q pass:true |
| GATE-11 物理验收（熄屏/本地键鼠/30 次循环/多屏 DPI） | NOT_RUN | 须真机物理观察，本线未做 |

未做：PL-P2 扫码进机、真机熄屏与本地输入、30 次开锁循环、多屏/DPI/电源、生产 503 守卫解除（不在本线权限）。
