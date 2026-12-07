import XCTest
@testable import DeskMopCore

final class ColorAndBackgroundTests: XCTestCase {
    func testParseHex() {
        let white = RGB.parse("#fff")
        XCTAssertEqual(white, RGB(r: 1, g: 1, b: 1))

        let blue = RGB.parse("0077ff")
        XCTAssertNotNil(blue)
        XCTAssertEqual(blue?.r ?? -1, 0, accuracy: 0.0001)
        XCTAssertEqual(blue?.g ?? -1, 119 / 255, accuracy: 0.0001)
        XCTAssertEqual(blue?.b ?? -1, 1, accuracy: 0.0001)

        XCTAssertEqual(RGB.parse("#11223344"), RGB.parse("112233"))
        XCTAssertNil(RGB.parse("#112233ZZ"))
        XCTAssertNil(RGB.parse("xyz"))
        XCTAssertNil(RGB.parse("#12"))
    }

    func testHexRoundTrip() {
        let parsed = RGB.parse("F5F5F7")
        XCTAssertEqual(parsed?.hex, "F5F5F7")
    }

    func testResolveBackground() {
        XCTAssertEqual(BackgroundResolver.resolve(.desktop, isDark: true), .desktop)
        XCTAssertEqual(BackgroundResolver.resolve(.desktop, isDark: false), .desktop)

        let color = BackgroundResolver.resolve(.color("#336699"), isDark: false)
        guard case .color(let rgb) = color else {
            return XCTFail("expected a color")
        }
        XCTAssertEqual(rgb, RGB.parse("336699"))

        XCTAssertEqual(BackgroundResolver.resolve(.color("nope"), isDark: false), .desktop)

        XCTAssertEqual(
            BackgroundResolver.resolve(.pictures(light: "day.png", dark: "night.png"), isDark: true),
            .picture("night.png")
        )
        XCTAssertEqual(
            BackgroundResolver.resolve(.pictures(light: "day.png", dark: "night.png"), isDark: false),
            .picture("day.png")
        )
        XCTAssertEqual(
            BackgroundResolver.resolve(.pictures(light: "day.png", dark: nil), isDark: true),
            .picture("day.png")
        )
        XCTAssertEqual(
            BackgroundResolver.resolve(.pictures(light: nil, dark: "night.png"), isDark: false),
            .picture("night.png")
        )
        XCTAssertEqual(
            BackgroundResolver.resolve(.pictures(light: nil, dark: nil), isDark: true),
            .desktop
        )
        XCTAssertEqual(
            BackgroundResolver.resolve(.pictures(light: "", dark: nil), isDark: false),
            .desktop
        )
        XCTAssertEqual(
            BackgroundResolver.resolve(.pictures(light: "", dark: "night.png"), isDark: false),
            .picture("night.png")
        )
    }
}
