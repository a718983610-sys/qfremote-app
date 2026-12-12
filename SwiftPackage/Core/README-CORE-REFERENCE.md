# 核心层只读引用说明

本目录 `Core/SwiftPackage/` 为 P31 交付原树（`01-p31-delivery.zip` 内 `SwiftPackage/`）的逐字复制，
共 11 个文件（Package.swift、Sources/QFRemoteAppleCore/ 5 个源码文件、Tests/QFRemoteAppleCoreTests/ 5 个测试文件）。

- 11 个文件 SHA-256 与 P31 登记逐项一致（见 REPORT.md §一对照表）。
- P36 CI 化验证（VERIFIED，2026-12-06 19:13 CST，36 PASS／0 FAIL／0 NOT_RUN）所验证的树与本目录逐字节一致：
  P36 报告 §一登记被测对象自 P35 交付原件逐字节复制入仓、11 文件 SHA-256 与 P31 登记逐项一致、未改任何源码与测试文件；
  P36 验真记录 P36-RESULT.md 结论 VERIFIED；父线当日日志登记「P38 喂出门解除（其材料 P31 原树与 P36 验证树逐字节一致，替换条件实质满足）」。
- 因此本包基线为 P31 树，P36 替换未发生（无须替换），REPORT.md §一如实登记。
- 本包未修改本目录内任何文件；核心层源码语义未改动。远控模块对核心层的全部衔接均在
  `Sources/QFRemoteAppleRemoteCoreAdapters/` 内以适配扩展方式实现，逐件登记于 REPORT.md §六。
