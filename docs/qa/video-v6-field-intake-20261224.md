# 视频 V6：三组/五段真机 intake（隔离工具）

`tools/qfr-cohort/video_v6_field.py` 是现场证据的**离线入口校验**，不是认证器：即使全部通过，`release_verified` 恒 `false`，仍需独立复核人核原始证据、身份和授权。

## 文档结构

```json
{
  "manifest": {
    "revision": "<40 hex 同版提交>",
    "deployment": "deploy-a",
    "samples": {
      "ev-pro-0": {
        "group": "pro", "account": "acct-pro", "device": "device-pro",
        "ticket": "ticket-pro", "session": "session-pro-0",
        "build": "<64 hex>", "scope": "authorized-device",
        "revision": "<40 hex>", "deployment": "deploy-a",
        "reviewer": "reviewer-a", "origin": "physical",
        "artifact_sha256": "<64 hex>",
        "entitlement": "pro_current", "real_device": true,
        "fast_authorized": true, "stream_authorized": true,
        "stage_proofs": {
          "first_frame": {"ref": "pf-...", "state": "observed", "ms": 120,
                          "started_at_ms": 1000, "ended_at_ms": 1120,
                          "clock_source": "host-monotonic", "sha256": "<64 hex>"}
        }
      }
    }
  },
  "rows": [ { "group": "pro", "...": "...", "evidence_ref": "ev-pro-0",
              "metrics": { "first_frame": {"state": "observed", "ms": 120, "proof_ref": "pf-..."} } } ]
}
```

## 硬规则

- 三组必须齐全：`ordinary`、`pro`、`pro_expired`；账号/设备/票据/会话跨组不得复用。
- 物理来源：`origin:'physical'`、`real_device:true`；fixture/loopback/合成一律拒。
- 同版：revision、deployment、build 与 manifest 绑定一致。
- 五段：`first_feedback`、`first_frame`、`first_input_echo`、`reconnect`、`continuous_60s`；observed/timeout 必须有整数 ms 和独立 proof；rejected 无 ms 但有 proof；未测必须全空。
- `continuous_60s`：只有有效 Pro 可 `observed` 且 ≥60000ms；普通/到期只能拒绝或未测。
- 到期组不得观察当前流、首帧、输入回显；`fast_authorized/stream_authorized` 必须 false。
- proof：唯一 ref、唯一 sha、时间窗与 ms 一致、clock_source 合法。
- 每项 observed 样本不足：`sufficient_samples:false`；<20 不报 p95。
- 输出：状态计数、p50（≥1）、p95（≥20）、缺失组、`release_verified:false`。

## 实测

11 个 Python 测试：空白模板拒收、完整物理清单通过但 release false、普通越权、到期观察、59999ms、proof 错窗、跨组身份、来源伪造、缺 proof、proof 复用、小样本不足。`evidence/python-v6-suite.log`。

**真实三组/五段/60 秒：0。** 模板 `video-v6-field-template-20261224.json` 是空白件；不得填写后当证据送检。
