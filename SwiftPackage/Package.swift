// swift-tools-version: 5.7
// 隔离候选、未经编译验证
// QFR-P38-IPHONE-REMOTE-CORE-20261206 · iPhone 远控核心原型（隔离先行）
// 本包为隔离候选，未经编译验证；不代表可编译通过，不代表真机行为。
// 核心层以只读引用方式依赖：Core/SwiftPackage 为 P31 原树逐字复制，
// 与 P36 CI 验证树逐字节一致（11 文件 SHA-256 见 REPORT.md §一），本包未改其中任何文件。
import PackageDescription

let package = Package(
    name: "QFRemoteAppleRemoteCore",
    platforms: [
        .macOS(.v13),
        .iOS(.v16),
    ],
    products: [
        .library(name: "QFRemoteAppleRemoteCore", targets: ["QFRemoteAppleRemoteCore"]),
        .library(name: "QFRemoteAppleRemoteCoreAdapters", targets: ["QFRemoteAppleRemoteCoreAdapters"]),
    ],
    dependencies: [
        .package(path: "Core/QFRemoteAppleFoundation"),
    ],
    targets: [
        .target(
            name: "QFRemoteAppleRemoteCore",
            dependencies: [.product(name: "QFRemoteAppleCore", package: "QFRemoteAppleFoundation")]
        ),
        .target(
            name: "QFRemoteAppleRemoteCoreAdapters",
            dependencies: [
                "QFRemoteAppleRemoteCore",
                .product(name: "QFRemoteAppleCore", package: "QFRemoteAppleFoundation"),
            ]
        ),
        .testTarget(
            name: "QFRemoteAppleRemoteCoreTests",
            dependencies: [
                "QFRemoteAppleRemoteCore",
                "QFRemoteAppleRemoteCoreAdapters",
                .product(name: "QFRemoteAppleCore", package: "QFRemoteAppleFoundation"),
            ]
        ),
    ]
)
