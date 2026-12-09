// swift-tools-version: 5.7
import PackageDescription

let package = Package(
    name: "QFRemoteAppleFoundation",
    products: [.library(name: "QFRemoteAppleCore", targets: ["QFRemoteAppleCore"])],
    dependencies: [],
    targets: [
        .target(name: "QFRemoteAppleCore"),
        .testTarget(name: "QFRemoteAppleCoreTests", dependencies: ["QFRemoteAppleCore"])
    ]
)
