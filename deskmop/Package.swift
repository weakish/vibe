// swift-tools-version: 6.0

import PackageDescription

var package = Package(
    name: "DeskMop",
    products: [
        .library(name: "DeskMopCore", targets: ["DeskMopCore"]),
    ],
    targets: [
        .target(name: "DeskMopCore"),
        .testTarget(
            name: "DeskMopCoreTests",
            dependencies: ["DeskMopCore"]
        ),
    ]
)

#if os(macOS)
package.platforms = [.macOS(.v13)]
package.products.append(
    .executable(name: "DeskMop", targets: ["DeskMop"])
)
package.targets.append(
    .executableTarget(
        name: "DeskMop",
        dependencies: ["DeskMopCore"],
        path: "macos/DeskMop",
        swiftSettings: [
            .swiftLanguageMode(.v5),
        ]
    )
)
#endif
