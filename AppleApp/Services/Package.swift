// swift-tools-version: 5.7
import PackageDescription

let package = Package(
    name: "AppleClientServices",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "AppleClientServices", targets: ["AppleClientServices"])],
    dependencies: [.package(path: "../../SwiftPackage/Core/QFRemoteAppleFoundation"), .package(path: "../../SwiftPackage")],
    targets: [
        .target(name: "AppleClientServices", dependencies: [.product(name: "QFRemoteAppleCore", package: "QFRemoteAppleFoundation"), .product(name: "QFRemoteAppleRemoteCore", package: "SwiftPackage")]),
        .testTarget(name: "AppleClientServicesTests", dependencies: ["AppleClientServices", .product(name: "QFRemoteAppleCore", package: "QFRemoteAppleFoundation"), .product(name: "QFRemoteAppleRemoteCore", package: "SwiftPackage")])
    ]
)
