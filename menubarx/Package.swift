// swift-tools-version: 6.0
import PackageDescription

#if os(macOS)
let package = Package(
    name: "MenubarX",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "MenubarXCore", targets: ["MenubarXCore"]),
        .executable(name: "MenubarX", targets: ["MenubarX"]),
    ],
    targets: [
        .target(name: "MenubarXCore"),
        .executableTarget(
            name: "MenubarX",
            dependencies: ["MenubarXCore"],
            swiftSettings: [.swiftLanguageMode(.v5)],
            linkerSettings: [.linkedFramework("Carbon")]
        ),
        .testTarget(name: "MenubarXCoreTests", dependencies: ["MenubarXCore"]),
    ]
)
#else
let package = Package(
    name: "MenubarX",
    products: [
        .library(name: "MenubarXCore", targets: ["MenubarXCore"]),
    ],
    targets: [
        .target(name: "MenubarXCore"),
        .testTarget(name: "MenubarXCoreTests", dependencies: ["MenubarXCore"]),
    ]
)
#endif
