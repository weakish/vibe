import XCTest
@testable import DeskMopCore

final class DisplayCatalogTests: XCTestCase {
    func testDedupesRefreshAndMarksCurrent() {
        let hidpi = DisplayMode(width: 1920, height: 1080, pixelWidth: 3840, pixelHeight: 2160, refreshRate: 60)
        let modes = [
            DisplayMode(width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, refreshRate: 60),
            DisplayMode(width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, refreshRate: 120),
            hidpi,
            DisplayMode(width: 1280, height: 720, pixelWidth: 1280, pixelHeight: 720, refreshRate: 60),
            DisplayMode(width: 320, height: 240, pixelWidth: 320, pixelHeight: 240, refreshRate: 60),
        ]

        let tiles = DisplayCatalog.tiles(modes: modes, current: hidpi)

        XCTAssertEqual(tiles.map(\.id), ["1920x1080@2", "1920x1080@1", "1280x720@1"])
        XCTAssertEqual(tiles[0].isCurrent, true)
        XCTAssertEqual(tiles[1].isCurrent, false)
        XCTAssertEqual(tiles[1].mode.refreshRate, 120)
        XCTAssertEqual(tiles[0].isCommonCapture, true)
        XCTAssertEqual(tiles[2].isCommonCapture, true)
        XCTAssertFalse(tiles.contains { $0.mode.width == 320 })
        XCTAssertEqual(tiles[2].thumbnailWidth, 96, accuracy: 0.001)
        XCTAssertEqual(tiles[2].thumbnailHeight, 54, accuracy: 0.001)
    }

    func testThumbnailFitsInsideMaxHeight() {
        let size = DisplayCatalog.thumbnailSize(width: 1000, height: 2000, maxWidth: 96, maxHeight: 64)
        XCTAssertEqual(size.height, 64, accuracy: 0.001)
        XCTAssertEqual(size.width, 32, accuracy: 0.001)
    }

    func testBestMatchPrefersClosestRefresh() {
        let modes = [
            DisplayMode(width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, refreshRate: 60),
            DisplayMode(width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, refreshRate: 120),
            DisplayMode(width: 1920, height: 1080, pixelWidth: 3840, pixelHeight: 2160, refreshRate: 120),
        ]
        let target = DisplayMode(width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, refreshRate: 100)
        let match = DisplayCatalog.bestMatch(in: modes, for: target)
        XCTAssertEqual(match?.refreshRate, 120)
        XCTAssertEqual(match?.pixelWidth, 1920)
    }

    func testRefreshLabel() {
        let zero = DisplayMode(width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, refreshRate: 0)
        XCTAssertNil(zero.refreshLabel)
        XCTAssertEqual(
            DisplayMode(width: 1, height: 1, pixelWidth: 2, pixelHeight: 2, refreshRate: 59.6).refreshLabel,
            "60 Hz"
        )
    }
}
