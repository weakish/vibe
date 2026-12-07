import XCTest
@testable import DeskMopCore

final class GeometryTests: XCTestCase {
    private let visible = DeskRect(x: 0, y: 40, width: 1000, height: 700)
    private let screen = DeskRect(x: 0, y: 0, width: 1000, height: 800)

    func testHalvesAndQuartersTileTheVisibleFrame() {
        let left = WindowSlots.frame(for: .leftHalf, visible: visible, screen: screen)
        let right = WindowSlots.frame(for: .rightHalf, visible: visible, screen: screen)
        XCTAssertEqual(left.maxX, right.x)
        XCTAssertEqual(left.width + right.width, visible.width)
        XCTAssertEqual(left.y, visible.y)
        XCTAssertEqual(right.height, visible.height)

        let top = WindowSlots.frame(for: .topHalf, visible: visible, screen: screen)
        let bottom = WindowSlots.frame(for: .bottomHalf, visible: visible, screen: screen)
        XCTAssertEqual(bottom.maxY, top.y)
        XCTAssertEqual(top.maxY, visible.maxY)

        let corners: [WindowSlot] = [.bottomLeft, .bottomRight, .topLeft, .topRight]
        let frames = corners.map { WindowSlots.frame(for: $0, visible: visible, screen: screen) }
        let area = frames.reduce(0) { $0 + $1.width * $1.height }
        XCTAssertEqual(area, visible.width * visible.height)
        XCTAssertEqual(Set(frames).count, 4)
    }

    func testOddSplitGivesTheExtraPointToTheSecondHalf() {
        let visible = DeskRect(x: 0, y: 0, width: 1001, height: 501)
        let left = WindowSlots.frame(for: .leftHalf, visible: visible, screen: visible)
        let right = WindowSlots.frame(for: .rightHalf, visible: visible, screen: visible)
        XCTAssertEqual(left.width, 500)
        XCTAssertEqual(right.width, 501)
        let bottom = WindowSlots.frame(for: .bottomHalf, visible: visible, screen: visible)
        let top = WindowSlots.frame(for: .topHalf, visible: visible, screen: visible)
        XCTAssertEqual(bottom.height, 250)
        XCTAssertEqual(top.height, 251)
    }

    func testCenteredClampsAndHideLeavesTheScreen() {
        let centered = WindowSlots.frame(
            for: .centered(width: 200, height: 100),
            visible: DeskRect(x: 0, y: 0, width: 1000, height: 800),
            screen: screen
        )
        XCTAssertEqual(centered, DeskRect(x: 400, y: 350, width: 200, height: 100))

        let clamped = WindowSlots.frame(
            for: .centered(width: 5000, height: -10),
            visible: visible,
            screen: screen
        )
        XCTAssertEqual(clamped.width, visible.width)
        XCTAssertEqual(clamped.height, 1)
        XCTAssertEqual(clamped.x, visible.x)

        let hidden = WindowSlots.frame(for: .hide, visible: visible, screen: screen)
        XCTAssertLessThanOrEqual(hidden.maxX, screen.x)
    }

    func testFillIsTheVisibleFrame() {
        XCTAssertEqual(
            WindowSlots.frame(for: .fill, visible: visible, screen: screen),
            visible
        )
    }

    func testAspectFillAndMenuBarStrip() {
        let canvas = DeskRect(x: 0, y: 0, width: 100, height: 100)
        let wide = AspectFill.destination(imageWidth: 200, imageHeight: 100, canvas: canvas)
        XCTAssertEqual(wide, DeskRect(x: -50, y: 0, width: 200, height: 100))

        let tall = AspectFill.destination(imageWidth: 100, imageHeight: 200, canvas: canvas)
        XCTAssertEqual(tall, DeskRect(x: 0, y: -50, width: 100, height: 200))

        let same = AspectFill.destination(imageWidth: 100, imageHeight: 100, canvas: canvas)
        XCTAssertEqual(same, canvas)

        let strip = MenuBarStrip.rect(screen: screen, visible: visible)
        XCTAssertEqual(strip, DeskRect(x: 0, y: 740, width: 1000, height: 60))
        XCTAssertEqual(
            MenuBarStrip.rect(screen: screen, visible: screen).height,
            0
        )

        let draw = AspectFill.drawRect(
            imageWidth: 100,
            imageHeight: 100,
            canvas: canvas,
            strip: DeskRect(x: 0, y: 80, width: 100, height: 20)
        )
        XCTAssertEqual(draw, DeskRect(x: 0, y: -80, width: 100, height: 100))
    }

    func testFlipYRoundTrip() {
        let rect = DeskRect(x: 10, y: 20, width: 30, height: 40)
        let flipped = ScreenCoordinates.flipY(rect: rect, primaryHeight: 800)
        XCTAssertEqual(flipped, DeskRect(x: 10, y: 740, width: 30, height: 40))
        XCTAssertEqual(ScreenCoordinates.flipY(rect: flipped, primaryHeight: 800), rect)
    }
}
