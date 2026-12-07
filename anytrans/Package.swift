// swift-tools-version: 6.0
import PackageDescription

#if os(macOS)
let package = Package(
    name: "AnyTrans",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "AnyTransCore", targets: ["AnyTransCore"]),
        .executable(name: "AnyTrans", targets: ["AnyTrans"]),
    ],
    targets: [
        .target(
            name: "CAnyTransSQL",
            publicHeadersPath: "include",
            linkerSettings: [.linkedLibrary("sqlite3")]
        ),
        .target(name: "AnyTransCore", dependencies: ["CAnyTransSQL"]),
        .executableTarget(
            name: "AnyTrans",
            dependencies: ["AnyTransCore"],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(name: "AnyTransCoreTests", dependencies: ["AnyTransCore"]),
    ]
)
#else
let package = Package(
    name: "AnyTrans",
    products: [
        .library(name: "AnyTransCore", targets: ["AnyTransCore"]),
    ],
    targets: [
        .target(
            name: "CAnyTransSQL",
            publicHeadersPath: "include",
            linkerSettings: [.linkedLibrary("sqlite3")]
        ),
        .target(name: "AnyTransCore", dependencies: ["CAnyTransSQL"]),
        .testTarget(name: "AnyTransCoreTests", dependencies: ["AnyTransCore"]),
    ]
)
#endif
