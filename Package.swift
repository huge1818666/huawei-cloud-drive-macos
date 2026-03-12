// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "HuaweiDrive",
    defaultLocalization: "zh-Hans",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "HuaweiDrive",
            path: "HuaweiDrive/Sources",
            resources: [.process("../Resources")]
        )
    ]
)
