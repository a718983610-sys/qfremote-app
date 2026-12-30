# Windows 同版安装器独立证据单（2026-12-31 CST）

状态：HOLD；仅仓库证据复核，不构建、运行或分发安装器，不改产品、冻结防护或生产配置。正式 0/8。

## 原始仓库读取结果
| 身份 | 完整提交 | Windows package.json 版本 | build-info.json 版本 | 相对共同基线 |
|---|---|---|---|---|
| 基线 main | 886c7bd89224dfbdf2e7e8775350e16af2ccb439 | 3.0.0 | 3.0.0 | — |
| 三端整合 | d779f9161ad60eab1374f5324e039a1414f31832 | 3.0.0 | 3.0.0 | ahead=1 behind=0, 239 changed, Windows 3 |
| Windows 专项 | 88dc02bd2a6b3ec6f2a4bc4e9f7d727af35e706d | 3.0.0 | 3.0.0 | ahead=1 behind=0, 97 changed, Windows 97 |

以上三树读取的两个元数据 Git blob 恒相同：
- windows/package.json: f6737aff48b76ffe930ea8e275d4fab3f1d7e55c
- windows/build-info.json: 46f3d3bca03b9b1b3b747c509bfe33f518a70bac

整合树与 Windows 专项互相 diverged，ahead=1 behind=1；merge base 为上述 main。版本字符串相同不等于二进制身份相同，也不构成同头验收。不能把专项口头构建结论搬成整合树安装器通过。

## CI 查询原始归档摘要
对以下六头分别按 push / workflow_dispatch / pull_request 查询 GitHub Actions（18 次，均成功返回空 workflow_runs），并非测试通过：
- 88dc02bd2a6b3ec6f2a4bc4e9f7d727af35e706d
- 3430a36447b7125d1ffae891c41120f14f156f36
- 44489efefcf4fc7be006513ad09ab2cff58d010f
- 18cbd5027c4f5209fcdde0bcaa3a8111bf7fde1c
- cf7541215c4a376e273bf38f13294333bfc31b65
- d779f9161ad60eab1374f5324e039a1414f31832

基线 886c7bd 的 workflow_dispatch 有两条 success：52245128946（Android 正式构建名）、52241238854（Android 未签名构建（Windows））。
后者实际 job 161550982200 / build-unsigned / success；其步骤含静态检查、单元测试、构建未签名 release APK、验包、上传未签名产物，均 success。artifact 18029410221 名称 QFRemote-v3.0.0-unsigned-886c7bd-apk，25,737,241 bytes，平台记录 archive digest sha256:07b4c227c3dbb8c1d29b989bf54219bde12b883405abdefbe7c3f77f00270fef，expired=false（查询时）。
这是 Android 在 Windows runner 上的记录，不是 Windows 安装器；未下载产物、未核实际文件字节，也不能抵三端整合头。
来源：https://github.com/a718983610-sys/qfremote-app/actions/runs/52241238854

## 独立未完成项与最小材料
1. 同头 Windows 客户端和安装件身份：由父线构建责任人提供已授权的固定提交、安装件 SHA-256、构建原始回执及签名状态；不能仅提供同版号。
2. 安装、已登录升级、未登录升级、卸载、回滚：由授权测试方提供各阶段原始回执及同一安装件身份，包含失败情形；本次 0/5 实测，不以历史计数抵账。
3. 宿主独立确认、授权撤销及用户同意边界：需独立验收证据，不把客户端 UI 成功或服务端接收冒充宿主执行成功。
4. 44 双套、冻结件、官网正式清单仍按各自独立验收口径；此单未作重跑或发布裁决。

本次仅新增此审计单；不创建新运行时构建 workflow，不做实机操作，不部署，不合 main。回滚点 d779f9161ad60eab1374f5324e039a1414f31832；放弃本审计分支即可，现网无需回滚。
