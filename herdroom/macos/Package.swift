// swift-tools-version:5.9
import PackageDescription

// The menu bar app is macOS-only. Linux builds the core and its tests.
let coreTargets: [Target] = [
    .target(name: "QuotaiCore"),
    .testTarget(name: "QuotaiCoreTests", dependencies: ["QuotaiCore"]),
]

#if os(macOS)
let package = Package(
    name: "Quotai",
    platforms: [.macOS(.v12)],
    products: [
        .library(name: "QuotaiCore", targets: ["QuotaiCore"]),
        .executable(name: "Herdroom", targets: ["QuotaiApp"]),
    ],
    targets: coreTargets + [
        .executableTarget(name: "QuotaiApp", dependencies: ["QuotaiCore"]),
    ]
)
#else
let package = Package(
    name: "Quotai",
    products: [
        .library(name: "QuotaiCore", targets: ["QuotaiCore"]),
    ],
    targets: coreTargets
)
#endif
