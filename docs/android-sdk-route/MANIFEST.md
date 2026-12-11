# 交付证据清单说明

本目录是提交到 ci/android-sdk-route 的证据快照。MANIFEST.sha256 覆盖本目录所有普通文件，排除清单自身；摘要逐件实算。

- REPORT.md：完整执行报告；ROUTE-DECISION.md：路线决定与续作命令。
- 00-TASK.md：当前任务书原文；INPUT/：其余原始附件及输入清单，未改写。
- LOGS/：实际命令的 .json（argv/cwd/起止UTC/exit_code）、.stdout、.stderr 原文。
- repository2-1.xml、google-repository.headers：实际官方清单与响应头。
- PACKAGE-LOCK.json：元数据候选及冻结目标；不是安装成功证明。
- ENVIRONMENT-STATE.json、ATTEMPTS.json、SOURCE-DIFF.txt：环境、真实尝试计数、零源码改动记录。
- SCRIPTS/：本轮证据采集与核验程序的最终源码；初次行数数字解析错误的失败日志亦保留。脚本内绝对路径记录本轮执行位置，未冒称任意目录可直接运行。

最终交付 ZIP 在此快照之外新增 TRANSPORT/、DELIVERY.json、DELIVERY-MANIFEST.sha256。外层清单覆盖所有实际交付文件（排除外层清单自身），并保留本目录 MANIFEST.sha256 原字节。最终提交/推送日志不能自包含于它们生成的同一提交，故置外层，避免循环改写证据。外层ZIP摘要只在回复/包外登记。SDK、缓存、证书文件、私钥、签名凭据不入包。
