// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "HuaweiDrive",
    defaultLocalization: "zh-Hans",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(url: "https://github.com/swiftlang/swift-testing.git", revision: "3a645830884aa4e5c1344c933e4de6984c215fca")
    ],
    targets: [
        .executableTarget(
            name: "HuaweiDrive",
            path: "HuaweiDrive/Sources",
            resources: [.process("../Resources")]
        ),
        .testTarget(
            name: "HuaweiDriveTests",
            dependencies: [
                "HuaweiDrive",
                .product(name: "Testing", package: "swift-testing")
            ],
            path: "HuaweiDrive/Tests"
        )
    ]
)
