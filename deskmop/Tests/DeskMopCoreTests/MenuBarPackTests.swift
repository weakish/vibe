import XCTest
@testable import DeskMopCore

final class MenuBarPackTests: XCTestCase {
    private let items = [
        BarItem(id: "A", x: 100, width: 20),
        BarItem(id: "B", x: 130, width: 20),
        BarItem(id: "C", x: 200, width: 40),
    ]

    func testNothingHiddenKeepsGaps() {
        let packed = MenuBarPacker.pack(items: items, hidden: [])
        XCTAssertEqual(packed.map(\.x), [100, 130, 200])
        XCTAssertTrue(packed.allSatisfy { !$0.hidden })
    }

    func testHidingTheMiddleClosesTheGap() {
        let packed = MenuBarPacker.pack(items: items, hidden: ["B"])
        XCTAssertEqual(packed, [
            PackedBarItem(id: "A", x: 180, hidden: false),
            PackedBarItem(id: "B", x: -10_000, hidden: true),
            PackedBarItem(id: "C", x: 200, hidden: false),
        ])
    }

    func testHidingTheLeadingItemPacksTheRest() {
        let packed = MenuBarPacker.pack(items: items, hidden: ["A"])
        XCTAssertEqual(origin("B", in: packed), 180)
        XCTAssertEqual(origin("C", in: packed), 200)
        XCTAssertTrue(packed.first { $0.id == "A" }?.hidden == true)
    }

    func testHidingTheTrailingItemSlidesTheOthersToItsEdge() {
        let packed = MenuBarPacker.pack(items: items, hidden: ["C"])
        XCTAssertEqual(origin("A", in: packed), 200)
        XCTAssertEqual(origin("B", in: packed), 220)
        XCTAssertEqual(packed.first { $0.id == "C" }?.x, -10_000)
    }

    func testUnsortedInputPacksInVisualOrder() {
        let reversed = [
            BarItem(id: "C", x: 200, width: 40),
            BarItem(id: "A", x: 100, width: 20),
            BarItem(id: "B", x: 130, width: 20),
        ]
        let packed = MenuBarPacker.pack(items: reversed, hidden: ["B"])
        XCTAssertEqual(packed.map(\.id), ["A", "B", "C"])
        XCTAssertEqual(origin("A", in: packed), 180)
        XCTAssertEqual(origin("C", in: packed), 200)
    }

    func testHidingEverythingMovesOffscreen() {
        let packed = MenuBarPacker.pack(items: items, hidden: ["A", "B", "C"])
        XCTAssertTrue(packed.allSatisfy { $0.hidden && $0.x == -10_000 })
    }

    private func origin(_ id: String, in packed: [PackedBarItem]) -> Double? {
        packed.first { $0.id == id }?.x
    }
}
