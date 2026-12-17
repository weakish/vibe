import Foundation
import XCTest
@testable import QuotaiCore

final class QuotaPoolsTests: XCTestCase {
    private let grok = QuotaPoolID(agent: "grok", pool: "")
    private let gemini = QuotaPoolID(agent: "agy", pool: "Gemini Models")
    private let other = QuotaPoolID(agent: "agy", pool: "Other Models")
    private let codex = QuotaPoolID(agent: "codex", pool: "codex")
    private let opencodeGo = QuotaPoolID(agent: "opencode-go", pool: "")

    func testOpenCodeGoUsesMonthlyRemainingForBarWidth() throws {
        let records = try parseQuotaStdout("""
        [
          {"agent":"opencode-go","detail":"","window":"5h","remaining":0.7,"resets":null},
          {"agent":"opencode-go","detail":"rate-limited","window":"weekly","remaining":0.2,"resets":null},
          {"agent":"opencode-go","detail":"","window":"monthly","remaining":0.5,"resets":null}
        ]
        """)
        let meters = quotaMeters(from: records)
        XCTAssertEqual(meters.map(\.id), [opencodeGo])
        XCTAssertEqual(meters[0].weekly, 0.2)
        XCTAssertEqual(meters[0].fiveHour, 0.7)
        XCTAssertEqual(meters[0].monthly, 0.5)
        XCTAssertEqual(meters[0].barWidth, 2.5)
        XCTAssertEqual(meters[0].shortWindowColor, .cool)
        XCTAssertEqual(
            meters[0].summary,
            "OpenCode Go: weekly 80% used, 5-hour 70% remaining, monthly 50% remaining"
        )

        XCTAssertEqual(QuotaMeter(id: codex, weekly: 0.5).barWidth, 4)
        XCTAssertEqual(QuotaMeter(id: opencodeGo, weekly: 0.5, monthly: 1).barWidth, 4)
        XCTAssertEqual(QuotaMeter(id: opencodeGo, weekly: 0.5, monthly: 0.75).barWidth, 3.5)
        XCTAssertEqual(QuotaMeter(id: opencodeGo, weekly: 0.5, monthly: 0.25).barWidth, 2)
        XCTAssertEqual(QuotaMeter(id: opencodeGo, weekly: 0.5, monthly: 0).barWidth, 1)
    }

    func testOpenCodeGoPeakHoursFollowWeekdayUTCWindows() throws {
        let parse = { (iso: String) throws -> Date in
            try Date.ISO8601FormatStyle().parse(iso)
        }
        // Thursday 2026-12-17
        XCTAssertFalse(isOpenCodeGoPeakHour(try parse("2026-12-17T00:59:59Z")))
        XCTAssertTrue(isOpenCodeGoPeakHour(try parse("2026-12-17T01:00:00Z")))
        XCTAssertTrue(isOpenCodeGoPeakHour(try parse("2026-12-17T03:59:59Z")))
        XCTAssertFalse(isOpenCodeGoPeakHour(try parse("2026-12-17T04:00:00Z")))
        XCTAssertFalse(isOpenCodeGoPeakHour(try parse("2026-12-17T05:59:59Z")))
        XCTAssertTrue(isOpenCodeGoPeakHour(try parse("2026-12-17T06:00:00Z")))
        XCTAssertTrue(isOpenCodeGoPeakHour(try parse("2026-12-17T09:59:59Z")))
        XCTAssertFalse(isOpenCodeGoPeakHour(try parse("2026-12-17T10:00:00Z")))
        // Saturday 2026-12-19 and Sunday 2026-12-20 are always off-peak
        XCTAssertFalse(isOpenCodeGoPeakHour(try parse("2026-12-19T02:00:00Z")))
        XCTAssertFalse(isOpenCodeGoPeakHour(try parse("2026-12-20T07:00:00Z")))

        XCTAssertEqual(
            nextOpenCodeGoPeakTransition(after: try parse("2026-12-17T03:15:00Z")),
            try parse("2026-12-17T04:00:00Z")
        )
        // Friday after 10:00 UTC rolls to Monday 01:00 UTC
        XCTAssertEqual(
            nextOpenCodeGoPeakTransition(after: try parse("2026-12-18T10:00:00Z")),
            try parse("2026-12-21T01:00:00Z")
        )

        let meter = QuotaMeter(id: opencodeGo, weekly: 0.2, fiveHour: 0.7, monthly: 0.5)
        XCTAssertTrue(meter.isPeak(at: try parse("2026-12-17T02:00:00Z")))
        XCTAssertFalse(meter.isPeak(at: try parse("2026-12-17T05:00:00Z")))
        XCTAssertEqual(
            meter.summary(at: try parse("2026-12-17T02:00:00Z")),
            "OpenCode Go: weekly 80% used, 5-hour 70% remaining, monthly 50% remaining, peak hours"
        )
        XCTAssertFalse(QuotaMeter(id: codex, weekly: 0.5).isPeak(at: try parse("2026-12-17T02:00:00Z")))
    }

    func testEachPoolUsesItsOwnWeeklyAndFiveHourWindows() throws {
        let records = try parseQuotaStdout("""
        [
          {"agent":"agy","detail":"Other Models","window":"weekly","remaining":0,"resets":null},
          {"agent":"agy","detail":"Other Models","window":"5h","remaining":0.5,"resets":null},
          {"agent":"agy","detail":"Gemini Models","window":"weekly","remaining":0.8,"resets":null},
          {"agent":"agy","detail":"Gemini Models","window":"weekly","remaining":0.7,"resets":null},
          {"agent":"agy","detail":"Gemini Models","window":"5h","remaining":0.19,"resets":null},
          {"agent":"agy","detail":"Gemini Models","window":"24h","remaining":0.01,"resets":null},
          {"agent":"codex","detail":"plus","window":"5h","remaining":0.51,"resets":null},
          {"agent":"codex","pool":"extra","detail":"extra plus","window":"weekly","remaining":0.22,"resets":null},
          {"agent":"grok","detail":"","window":"weekly","remaining":0.3,"resets":null}
        ]
        """)
        let meters = quotaMeters(from: records)
        XCTAssertEqual(meters.map(\.id), [grok, gemini, other, codex, QuotaPoolID(agent: "codex", pool: "extra")])
        XCTAssertEqual(meters.map(\.weekly), [0.3, 0.7, 0, nil, 0.22])
        XCTAssertEqual(meters.map(\.fiveHour), [nil, 0.19, 0.5, 0.51, nil])
        XCTAssertEqual(meters.map(\.shortWindowColor), [.neutral, .warm, .amber, .cool, .neutral])
        XCTAssertEqual(meters[1].summary, "Antigravity · Gemini Models: weekly 30% used, 5-hour 19% remaining")
        XCTAssertEqual(meters[2].weeklyUsed, 1)
        XCTAssertNil(meters[3].weeklyUsed)
    }

    func testWeeklyResetLeavesAnEmptyBarAndReadableFiveHourQuota() {
        let meter = QuotaMeter(id: codex, weekly: 1, fiveHour: 0.05)
        XCTAssertEqual(meter.weeklyUsed, 0)
        XCTAssertEqual(meter.shortWindowColor, .warm)
        XCTAssertEqual(meter.summary, "Codex: weekly 0% used, 5-hour 5% remaining")
    }

    func testAutomaticSlotsPreferOnePoolPerInstalledAgent() throws {
        try withDefaults { defaults in
            var selection = MenuBarPoolSelection(defaults: defaults)
            let meters = [other, codex, grok, gemini].map { QuotaMeter(id: $0, weekly: 0.5) }
            selection.update(meters: meters.filter { $0.id != grok }, installedAgents: ["agy", "codex"])
            XCTAssertEqual(selection.meters.map(\.id), [gemini, other, codex])
            selection.update(meters: meters, installedAgents: ["grok", "agy", "codex"])
            XCTAssertEqual(selection.meters.map(\.id), [grok, gemini, codex])
            guard case let .submenu(_, entries) = selection.submenu else {
                return XCTFail("expected pool options")
            }
            XCTAssertTrue(entries.contains(.option(
                title: "Antigravity · Other Models",
                action: .toggleMenuBarPool(other),
                checked: false,
                enabled: false
            )))
        }
    }

    func testCustomSelectionSurvivesFailuresAndPersistsAcrossLaunches() throws {
        try withDefaults { defaults in
            var selection = MenuBarPoolSelection(defaults: defaults)
            let agents: Set<String> = ["grok", "agy", "codex"]
            let meters = [grok, gemini, other, codex].map { QuotaMeter(id: $0, weekly: 0.5) }
            selection.update(meters: meters, installedAgents: agents)
            selection.toggle(other, defaults: defaults)
            XCTAssertEqual(selection.meters.map(\.id), [grok, gemini, codex])
            selection.toggle(grok, defaults: defaults)
            selection.toggle(other, defaults: defaults)

            var restored = MenuBarPoolSelection(defaults: defaults)
            restored.update(meters: meters.filter { $0.id.agent != "agy" }, installedAgents: agents)
            XCTAssertEqual(restored.meters.map(\.id), [gemini, other, codex])
            XCTAssertEqual(restored.meters.map(\.weekly), [nil, nil, 0.5])
            restored.update(meters: meters.filter { $0.id.agent != "agy" }, installedAgents: ["grok", "codex"])
            XCTAssertEqual(restored.meters.map(\.id), [codex])
            restored.update(meters: meters, installedAgents: agents)
            XCTAssertEqual(restored.meters.map(\.id), [gemini, other, codex])
            for id in [gemini, other, codex] {
                restored.toggle(id, defaults: defaults)
            }
            var empty = MenuBarPoolSelection(defaults: defaults)
            empty.update(meters: meters, installedAgents: agents)
            XCTAssertTrue(empty.meters.isEmpty)
        }
    }

    func testStoredCustomPoolsAreSortedIntoCanonicalOrder() throws {
        try withDefaults { defaults in
            defaults.set([
                ["agent": "codex", "pool": "extra"],
                ["agent": "agy", "pool": "Other Models"],
                ["agent": "grok", "pool": ""],
            ], forKey: "menuBarPools")
            var selection = MenuBarPoolSelection(defaults: defaults)
            let extraCodex = QuotaPoolID(agent: "codex", pool: "extra")
            let meters = [extraCodex, other, grok, gemini, codex].map { QuotaMeter(id: $0, weekly: 0.5) }
            selection.update(meters: meters, installedAgents: ["grok", "agy", "codex"])
            XCTAssertEqual(selection.meters.map(\.id), [grok, other, extraCodex])
            XCTAssertEqual(
                selection.meters.map(\.summary),
                [
                    "Grok: weekly 50% used",
                    "Antigravity · Other Models: weekly 50% used, 5-hour unavailable",
                    "Codex · extra: weekly 50% used, 5-hour unavailable",
                ]
            )
            guard case let .submenu(_, entries) = selection.submenu else {
                return XCTFail("expected pool options")
            }
            let submenuPoolIDs = entries.compactMap { entry -> QuotaPoolID? in
                guard case let .option(_, .toggleMenuBarPool(id), _, _) = entry else { return nil }
                return id
            }
            XCTAssertEqual(submenuPoolIDs, [grok, gemini, other, codex, extraCodex])
        }
    }

    func testDetailsMenuMetersTooltipAndSubmenuSharePoolOrder() throws {
        try withDefaults { defaults in
            let stdout = """
            [
              {"agent":"codex","pool":"extra","window":"weekly","remaining":0.4,"resets":null,"detail":"extra plus"},
              {"agent":"codex","window":"","remaining":null,"resets":null,"detail":"ordinary usage blocked"},
              {"agent":"agy","window":"weekly","remaining":0.2,"resets":null,"detail":"Other Models"},
              {"agent":"codex","pool":"codex","window":"5h","remaining":0.8,"resets":null,"detail":"codex plus"},
              {"agent":"codex","pool":"codex","window":"weekly","remaining":0.6,"resets":null,"detail":"codex plus"},
              {"agent":"agy","window":"5h","remaining":0.9,"resets":null,"detail":"Gemini Models"},
              {"agent":"agy","window":"weekly","remaining":0.7,"resets":null,"detail":"Gemini Models"},
              {"agent":"grok","window":"weekly","remaining":0.5,"resets":null,"detail":"SuperGrok"}
            ]
            """
            let presentation = presentationAfterQuotaRun(
                previous: .idle,
                stdout: stdout,
                stderr: "",
                exitCode: 0,
                failure: nil
            )
            var selection = MenuBarPoolSelection(defaults: defaults)
            selection.update(meters: presentation.meters, installedAgents: ["grok", "agy", "codex"])

            let extraCodex = QuotaPoolID(agent: "codex", pool: "extra")
            XCTAssertEqual(presentation.meters.map(\.id), [grok, gemini, other, codex, extraCodex])
            XCTAssertEqual(selection.meters.map(\.id), [grok, gemini, codex])

            let entries = menuEntries(
                presentation: presentation,
                refreshing: false,
                poolSubmenu: selection.submenu
            )
            XCTAssertEqual(
                Array(entries.prefix(8)),
                [
                    .label("grok  weekly  50%  —  SuperGrok"),
                    .label("agy  5h  90%  —  Gemini Models"),
                    .label("agy  weekly  70%  —  Gemini Models"),
                    .label("agy  weekly  20%  —  Other Models"),
                    .label("codex  5h  80%  —  codex plus"),
                    .label("codex  weekly  60%  —  codex plus"),
                    .label("codex  weekly  40%  —  extra plus"),
                    .label("codex  —  —  ordinary usage blocked"),
                ]
            )
            guard case let .submenu(_, submenuEntries) = selection.submenu else {
                return XCTFail("expected pool options")
            }
            let submenuPoolIDs = submenuEntries.compactMap { entry -> QuotaPoolID? in
                guard case let .option(_, .toggleMenuBarPool(id), _, _) = entry else { return nil }
                return id
            }
            XCTAssertEqual(submenuPoolIDs, [grok, gemini, other, codex, extraCodex])
        }
    }

    private func withDefaults(_ test: (UserDefaults) -> Void) throws {
        let name = "herdroom-menu-bar-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        test(defaults)
    }
}
