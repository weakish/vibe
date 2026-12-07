import XCTest
@testable import DeskMopCore

final class StageJournalTests: XCTestCase {
    func testRoundTripPreservesBaselines() throws {
        let mode = DisplayMode(width: 1512, height: 982, pixelWidth: 3024, pixelHeight: 1964, refreshRate: 120)
        var journal = StageJournal.empty
        journal.displays = [
            SavedDisplay(
                vendor: 1, model: 2, serial: 3,
                frame: DeskRect(x: 0, y: 0, width: 1512, height: 982),
                mode: mode, displayUUID: "AEF25452-9DCD-48EB-A24D-492E052801B4"
            ),
        ]
        journal.wallpapers = [
            SavedWallpaper(
                vendor: 4,
                model: 5,
                serial: 6,
                frame: DeskRect(x: 0, y: 0, width: 1512, height: 982),
                path: "/wall.jpg",
                scalingRaw: 2,
                clips: true
            ),
        ]
        journal.windows = [
            SavedWindow(windowID: 7, pid: 40, title: "Notes", owner: "Notes", frame: DeskRect(x: 10, y: 20, width: 30, height: 40), wasMinimized: false, weMinimized: true),
        ]
        journal.menuItems = [
            SavedMenuItem(windowID: 9, pid: 80, owner: "Dropbox", x: 1000, y: 0, width: 24, height: 24, moved: false),
        ]

        let staged = journal.withApplied(StageConfig.idle)
        let data = try JSONEncoder().encode(staged)
        let decoded = try JSONDecoder().decode(StageJournal.self, from: data)

        XCTAssertTrue(decoded.staged)
        XCTAssertEqual(decoded.applied, .idle)
        XCTAssertEqual(decoded.displays, journal.displays)
        XCTAssertEqual(decoded.wallpapers, journal.wallpapers)
        XCTAssertEqual(decoded.windows, journal.windows)
        XCTAssertEqual(decoded.menuItems, journal.menuItems)
    }

    func testPartialJSONUsesDefaults() throws {
        let decoded = try JSONDecoder().decode(StageJournal.self, from: Data(#"{"staged":true}"#.utf8))
        XCTAssertTrue(decoded.staged)
        XCTAssertEqual(decoded.applied.hideIcons, true)
        XCTAssertEqual(decoded.displays, [])
        XCTAssertEqual(decoded.applied.interfaceSize, .regular)
    }

    func testEffectsIgnoreMenuItemOrder() {
        var first = StageConfig.idle
        first.hiddenMenuItemIDs = ["b", "a"]
        var second = first
        second.hiddenMenuItemIDs = ["a", "b"]
        second.interfaceSize = .large
        XCTAssertEqual(first.effects, second.effects)
    }
}
