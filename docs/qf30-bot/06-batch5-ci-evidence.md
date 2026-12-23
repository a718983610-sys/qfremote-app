# 第五批 CI 证据（补齐）

基线提交 `83dadf60cbfcddccd879bcdbac23629ceb54496b`。后续补丁 `e8d3fbbdc8505b1671edc8de78060729d03f8917` 只收紧改密锁，不改变下列 Android 指纹负测。这不是真机验收。

| 端 | 提交 | 结论 | 运行 |
| --- | --- | --- | --- |
| Android push | 83dadf6 | 成功 | https://github.com/a718983610-sys/qfremote-app/actions/runs/51233517276 |
| Android push | e8d3fbb | 成功 | https://github.com/a718983610-sys/qfremote-app/actions/runs/51234921571 |
| Android 负测 `SIMULATE_WRONG_VAR=QFR_NATIVE_GATEWAY` | 83dadf6 | 指纹不符，native build 之前失败，`apk_uploaded=no` | https://github.com/a718983610-sys/qfremote-app/actions/runs/51233558619 |
| Apple unsigned | 83dadf6 | 成功（模拟器与未签名 IPA 候选） | https://github.com/a718983610-sys/qfremote-app/actions/runs/51233517764 |
| Apple unsigned | e8d3fbb | 失败：`build-apple-unsigned` 在拿到 runner 之前被取消（`started=null`，无步骤）。不是产品断言失败 | https://github.com/a718983610-sys/qfremote-app/actions/runs/51234921592 |
| Web / server | e8d3fbb | 成功 | https://github.com/a718983610-sys/qfremote-app/actions/runs/51234921563 |
| Windows unsigned | 83dadf6 与 e8d3fbb | 预期红灯 `BLOCKED_PREBUILD`（父线 B2 未接入） | 同批 push |

Windows 注入在父线 B2 替换件接入前继续保持红灯。
