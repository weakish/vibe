// swift-tools-version: 6.0

import PackageDescription

var package = Package(
    name: "BX",
    products: [
        .library(name: "BXCore", targets: ["BXCore"]),
    ],
    targets: [
        .target(name: "BXCore"),
        .testTarget(name: "BXCoreTests", dependencies: ["BXCore"]),
    ]
)

#if os(macOS)
package.platforms = [.macOS(.v14)]
package.products.append(.executable(name: "BX", targets: ["BX"]))
package.targets.append(
    .executableTarget(
        name: "BX",
        dependencies: ["BXCore"],
        path: "macos/BX",
        swiftSettings: [.swiftLanguageMode(.v5)]
    )
)
#endif
