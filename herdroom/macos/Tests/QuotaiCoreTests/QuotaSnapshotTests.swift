import Foundation
import XCTest
@testable import QuotaiCore

final class QuotaSnapshotTests: XCTestCase {
    func testFormatRemainingMatchesTheCLI() {
        XCTAssertEqual(formatRemaining(nil), "—")
        XCTAssertEqual(formatRemaining(0.888759), "88.9%")
        XCTAssertEqual(formatRemaining(1), "100%")
        XCTAssertEqual(formatRemaining(0.68), "68%")
        XCTAssertEqual(formatRemaining(0.92), "92%")
        XCTAssertEqual(formatRemaining(0), "0%")
        XCTAssertEqual(formatRemaining(0.125), "12.5%")
        XCTAssertEqual(formatRemaining(0.005), "0.5%")
        XCTAssertEqual(formatRemaining(0.0005), "0.1%")
        XCTAssertEqual(formatRemaining(0.0015), "0.1%")
        XCTAssertEqual(formatRemaining(1e20), "10000000000000000000000%")
        XCTAssertEqual(formatRemaining(.greatestFiniteMagnitude), "—")
    }

    func testMenuRecalculatesResetCountdownFromTheSameSnapshot() throws {
        let now = try Date.ISO8601FormatStyle().parse("2026-12-09T06:06:09Z")
        let presentation = presentationAfterQuotaRun(
            previous: .idle,
            stdout: twoWindowJSON,
            stderr: "",
            exitCode: 0,
            failure: nil
        )
        let entries = menuEntries(presentation: presentation, refreshing: false, now: now)
        XCTAssertEqual(
            Array(entries.prefix(5)),
            [
                .label("grok  —  —  Usage limits are managed by your team."),
                .label("agy  weekly  88.9%  2h15m  Gemini Models"),
                .label("agy  5h  100%  —  Gemini Models"),
                .label("codex  5h  92%  due  plus"),
                .label("codex  weekly  68%  due  plus"),
            ]
        )
        let reopened = menuEntries(
            presentation: presentation,
            refreshing: false,
            now: now.addingTimeInterval(2 * 3600 + 14 * 60 + 30)
        )
        XCTAssertEqual(
            reopened[1],
            .label("agy  weekly  88.9%  <1m  Gemini Models")
        )
        let earlier = try Date.ISO8601FormatStyle().parse("2026-12-07T00:00:00Z")
        let earlierEntries = menuEntries(presentation: presentation, refreshing: false, now: earlier)
        XCTAssertEqual(earlierEntries[1], .label("agy  weekly  88.9%  2d8h  Gemini Models"))
    }

    func testPartialFailureShowsRowsAndTheAgentError() {
        let stderr = """
        ┌──────────────┐
        │ Usage limit  │
        └──────────────┘
        grok: usage modal frame not found

        """
        let presentation = presentationAfterQuotaRun(
            previous: .idle,
            stdout: twoWindowJSON,
            stderr: stderr,
            exitCode: 1,
            failure: nil
        )
        XCTAssertEqual(presentation.errorLines, ["grok: usage modal frame not found"])
        XCTAssertFalse(presentation.records.isEmpty)
    }

    func testRefreshKeepsCachedRowsAndMarksOnlyTheFailedProviderStale() {
        let firstUpdate = Date(timeIntervalSince1970: 1_000_000)
        let nextUpdate = firstUpdate.addingTimeInterval(8 * 60)
        let cached = presentationAfterQuotaRun(
            previous: .idle, stdout: twoWindowJSON, stderr: "", exitCode: 0, failure: nil, now: firstUpdate
        )
        let refreshing = menuEntries(presentation: cached, refreshing: true, now: nextUpdate)
        XCTAssertTrue(refreshing.contains(.label("Refreshing… · last updated 8m ago")))
        XCTAssertTrue(refreshing.contains(.label("agy  5h  100%  —  Gemini Models")))

        let stdout = #"[{"agent":"codex","window":"weekly","remaining":0.75,"resets":null,"detail":"plus"}]"#
        let partial = presentationAfterQuotaRun(
            previous: cached, stdout: stdout, stderr: "agy: timeout", exitCode: 1, failure: nil,
            installedAgents: ["codex", "agy"], now: nextUpdate
        )
        let entries = menuEntries(presentation: partial, refreshing: false, now: nextUpdate)
        XCTAssertEqual(
            Array(entries.prefix(3)),
            [
                .label("agy  weekly  88.9%  20784d18h  Gemini Models  stale · updated 8m ago"),
                .label("agy  5h  100%  —  Gemini Models  stale · updated 8m ago"),
                .label("codex  weekly  75%  —  plus"),
            ]
        )
        XCTAssertTrue(entries.contains(.label("Updated just now")))
        XCTAssertEqual(partial.staleAgents, ["agy"])
        XCTAssertEqual(partial.updatedByAgent, ["codex": nextUpdate, "agy": firstUpdate])
        XCTAssertEqual(partial.meters.map(\.id.agent), ["codex"])
    }

    func testSkipLinesStayOutOfTheErrorList() {
        let stderr = """
        skip grok: not on PATH
        agy: usage timed out
        """
        let presentation = presentationAfterQuotaRun(
            previous: .idle,
            stdout: "[]",
            stderr: stderr,
            exitCode: 1,
            failure: nil
        )
        XCTAssertEqual(presentation.skipLines, ["skip grok: not on PATH"])
        XCTAssertEqual(presentation.errorLines, ["agy: usage timed out"])
        XCTAssertTrue(presentation.meters.isEmpty)
        XCTAssertTrue(presentation.records.isEmpty)
    }

    func testTimeoutKeepsThePreviousRows() {
        let previous = presentationAfterQuotaRun(
            previous: .idle,
            stdout: twoWindowJSON,
            stderr: "",
            exitCode: 0,
            failure: nil
        )
        let next = presentationAfterQuotaRun(
            previous: previous,
            stdout: "{",
            stderr: "skip agy: not on PATH\n",
            exitCode: nil,
            failure: .timedOut
        )
        XCTAssertEqual(next.records, previous.records)
        XCTAssertEqual(next.updatedByAgent, previous.updatedByAgent)
        XCTAssertEqual(next.staleAgents, ["agy", "codex", "grok"])
        XCTAssertTrue(next.meters.isEmpty)
        XCTAssertEqual(next.skipLines, ["skip agy: not on PATH"])
        XCTAssertEqual(next.errorLines, ["quota.py timed out"])
    }

    func testEmptyFailureKeepsPreviousRows() {
        let previous = QuotaPresentation(
            meters: [],
            records: [QuotaRecord(agent: "agy", window: "weekly", remaining: 1, resets: nil, detail: "Gemini Models")],
            skipLines: [],
            errorLines: []
        )
        for stdout in [" \n", "[]"] {
            let next = presentationAfterQuotaRun(
                previous: previous,
                stdout: stdout,
                stderr: "",
                exitCode: 1,
                failure: nil
            )
            XCTAssertEqual(next.records, previous.records)
            XCTAssertTrue(next.meters.isEmpty)
            XCTAssertEqual(next.errorLines, ["quota.py exited 1"])
        }
    }

    func testInvalidJSONKeepsThePreviousRows() {
        let previous = QuotaPresentation(
            meters: [],
            records: [QuotaRecord(agent: "agy", window: "weekly", remaining: 1, resets: nil, detail: "x")],
            skipLines: [],
            errorLines: []
        )
        let next = presentationAfterQuotaRun(
            previous: previous,
            stdout: "{",
            stderr: "agy: bad payload",
            exitCode: 1,
            failure: nil
        )
        XCTAssertEqual(next.records, previous.records)
        XCTAssertEqual(
            next.errorLines,
            ["invalid quota JSON: expected an array of quota rows", "agy: bad payload"]
        )
    }

    func testMissingRemainingKeyIsRejected() {
        let stdout = #"[{"agent":"agy","window":"weekly","resets":null,"detail":"x"}]"#
        XCTAssertThrowsError(try parseQuotaStdout(stdout))
    }

    func testUnstructuredStderrBecomesOneLine() {
        let long = String(repeating: "x", count: 200)
        let presentation = presentationAfterQuotaRun(
            previous: .idle,
            stdout: "",
            stderr: "hello\n\(long)\n",
            exitCode: 1,
            failure: nil
        )
        XCTAssertEqual(presentation.errorLines.count, 1)
        XCTAssertTrue(presentation.errorLines[0].hasPrefix("stderr: \(String(repeating: "x", count: 160 - "stderr: ".count))"))
        XCTAssertTrue(presentation.errorLines[0].hasSuffix("…"))
        XCTAssertLessThanOrEqual(presentation.errorLines[0].count, 161)
    }

    func testNoAgentsAvailableClearsNothingWhenRowsAlreadyExist() {
        let previous = QuotaPresentation(
            meters: [],
            records: [QuotaRecord(agent: "agy", window: "5h", remaining: 1, resets: nil, detail: "Gemini Models")],
            skipLines: [],
            errorLines: []
        )
        let stderr = """
        skip agy: not on PATH
        skip codex: not on PATH
        skip grok: not on PATH
        no quota agents available
        """
        let next = presentationAfterQuotaRun(
            previous: previous,
            stdout: "",
            stderr: stderr,
            exitCode: 1,
            failure: nil
        )
        XCTAssertEqual(next.records, previous.records)
        XCTAssertEqual(next.skipLines, [
            "skip agy: not on PATH",
            "skip codex: not on PATH",
            "skip grok: not on PATH",
        ])
        XCTAssertEqual(next.errorLines, ["no quota agents available"])
    }

    func testMenuListsRowsNotesAndActions() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let presentation = QuotaPresentation(
            meters: [],
            records: [QuotaRecord(agent: "agy", window: "weekly", remaining: 0.889, resets: nil, detail: "Gemini Models")],
            skipLines: ["skip grok: not on PATH"],
            errorLines: ["codex: not signed in"],
            updatedByAgent: ["agy": now.addingTimeInterval(-8 * 60)]
        )
        XCTAssertEqual(
            menuEntries(presentation: presentation, refreshing: false, now: now),
            [
                .label("agy  weekly  88.9%  —  Gemini Models"),
                .separator,
                .label("skip grok: not on PATH"),
                .label("codex: not signed in"),
                .separator,
                refreshScheduleSubmenu(selection: .interval(defaultRefreshInterval)),
                .label("Updated 8m ago"),
                .button(title: "Refresh", action: .refresh, enabled: true),
                .button(title: "Quit", action: .quit, enabled: true),
            ]
        )
    }

    func testRefreshingWithNoRowsDisablesRefresh() {
        XCTAssertEqual(
            menuEntries(presentation: .idle, refreshing: true),
            [
                .label("Refreshing…"),
                .separator,
                refreshScheduleSubmenu(selection: .interval(defaultRefreshInterval)),
                .button(title: "Refreshing…", action: .refresh, enabled: false),
                .button(title: "Quit", action: .quit, enabled: true),
            ]
        )
    }

    func testMenuShowsTheRefreshSchedule() {
        XCTAssertEqual(
            menuEntries(
                presentation: .idle,
                refreshing: false,
                scheduleNote: "Invalid QUOTAI_REFRESH_INTERVAL: soon",
                refreshSelection: nil
            ),
            [
                .label("No quotas"),
                .separator,
                .label("Invalid QUOTAI_REFRESH_INTERVAL: soon"),
                refreshScheduleSubmenu(selection: nil),
                .button(title: "Refresh", action: .refresh, enabled: true),
                .button(title: "Quit", action: .quit, enabled: true),
            ]
        )
        guard case let .submenu(title, entries) = refreshScheduleSubmenu(selection: .interval(90)) else {
            return XCTFail("expected a submenu")
        }
        XCTAssertEqual(title, "Every 90 seconds")
        XCTAssertFalse(entries.contains { entry in
            if case let .option(_, _, checked, _) = entry { return checked }
            return false
        })
        guard case let .submenu(offTitle, _) = refreshScheduleSubmenu(selection: .off) else {
            return XCTFail("expected a submenu")
        }
        XCTAssertEqual(offTitle, "Scheduled refresh off")
    }

    func testUnsetRefreshIntervalIsFifteenMinutes() {
        XCTAssertEqual(resolveRefreshInterval(environment: [:]), .interval(15 * 60))
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "  "]),
            .interval(defaultRefreshInterval)
        )
    }

    func testRefreshIntervalAcceptsMinutesSecondsAndHours() {
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "15"]),
            .interval(15 * 60)
        )
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "15m"]),
            .interval(15 * 60)
        )
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "90s"]),
            .interval(90)
        )
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "1h"]),
            .interval(3600)
        )
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "1.5m"]),
            .interval(90)
        )
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "15 min"]),
            .interval(900)
        )
    }

    func testRefreshIntervalRejectsZeroAndUnknownUnits() {
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "0"]),
            .invalid("Invalid QUOTAI_REFRESH_INTERVAL: 0")
        )
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "soon"]),
            .invalid("Invalid QUOTAI_REFRESH_INTERVAL: soon")
        )
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "-5m"]),
            .invalid("Invalid QUOTAI_REFRESH_INTERVAL: -5m")
        )
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "off"]),
            .off
        )
    }

    func testRefreshIntervalMustFitTheTimerRange() {
        for invalid in ["1e-30s", "504911233s", "1e308h", "nan", "inf"] {
            XCTAssertEqual(
                resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": invalid]),
                .invalid("Invalid QUOTAI_REFRESH_INTERVAL: \(invalid)")
            )
        }
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "0.0001s"]),
            .interval(0.0001)
        )
        XCTAssertEqual(
            resolveRefreshInterval(environment: ["QUOTAI_REFRESH_INTERVAL": "504911232s"]),
            .interval(504_911_232)
        )
    }

    func testRefreshIntervalLabelUsesTheLargestWholeUnit() {
        XCTAssertEqual(refreshIntervalLabel(15 * 60), "Every 15 minutes")
        XCTAssertEqual(refreshIntervalLabel(60), "Every minute")
        XCTAssertEqual(refreshIntervalLabel(3600), "Every hour")
        XCTAssertEqual(refreshIntervalLabel(2 * 3600), "Every 2 hours")
        XCTAssertEqual(refreshIntervalLabel(90), "Every 90 seconds")
        XCTAssertEqual(refreshIntervalLabel(1), "Every second")
        XCTAssertEqual(refreshIntervalLabel(0.96), "Every second")
        XCTAssertEqual(refreshIntervalLabel(0.01), "Every <0.1 seconds")
        XCTAssertFalse(refreshIntervalLabel(Double(Int.max) * 3600).isEmpty)
    }

    func testRecordLineFlattensNewlines() {
        let line = recordLine(QuotaRecord(
            agent: "agy",
            window: "weekly",
            remaining: 1,
            resets: nil,
            detail: "Gemini\nModels"
        ), now: Date())
        XCTAssertEqual(line, "agy  weekly  100%  —  Gemini Models")
    }

    func testOpenCodeGoErrorLineIsRecognized() {
        let presentation = presentationAfterQuotaRun(
            previous: .idle,
            stdout: "",
            stderr: "opencode-go: HTTP 401: Unauthorized\n",
            exitCode: 1,
            failure: nil
        )
        XCTAssertEqual(presentation.errorLines, ["opencode-go: HTTP 401: Unauthorized"])
    }

    func testMenuIncludesOpenCodeGoKeyEntryWhenProvided() {
        let entry = QuotaMenuEntry.button(
            title: "Set OpenCode Go API Key…",
            action: .configureOpenCodeGoKey,
            enabled: true
        )
        let entries = menuEntries(
            presentation: .idle,
            refreshing: false,
            openCodeGoKeyEntry: entry
        )
        XCTAssertTrue(entries.contains(entry))
    }
}

final class RefreshScheduleTests: XCTestCase {
    func testRefreshOnOpenIsIndependentOfTheInterval() {
        withDefaults { defaults in
            XCTAssertFalse(storedRefreshOnOpen(defaults: defaults))
            _ = applyingRefreshSchedule(.off, defaults: defaults)
            saveRefreshOnOpen(true, defaults: defaults)
            XCTAssertTrue(storedRefreshOnOpen(defaults: defaults))
            XCTAssertEqual(storedRefreshSchedule(defaults: defaults), .off)
            guard case let .submenu(_, entries) = refreshScheduleSubmenu(selection: .off, refreshOnOpen: true) else {
                return XCTFail("expected refresh settings")
            }
            XCTAssertTrue(entries.contains(.option(title: "Off", action: .setRefreshSchedule(.off), checked: true)))
            XCTAssertTrue(entries.contains(.option(title: "Refresh on Open", action: .toggleRefreshOnOpen, checked: true)))
            _ = applyingRefreshSchedule(.interval(5 * 60), defaults: defaults)
            XCTAssertTrue(storedRefreshOnOpen(defaults: defaults))
        }
    }

    func testRefreshOnOpenWaitsOneMinuteAfterTheLastCheck() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertFalse(shouldRefreshOnOpen(enabled: false, lastCheck: nil, now: now))
        XCTAssertTrue(shouldRefreshOnOpen(enabled: true, lastCheck: nil, now: now))
        XCTAssertFalse(shouldRefreshOnOpen(enabled: true, lastCheck: now.addingTimeInterval(-59), now: now))
        XCTAssertTrue(shouldRefreshOnOpen(enabled: true, lastCheck: now.addingTimeInterval(-60), now: now))
    }

    func testStoredChoiceIsFifteenMinutesUntilTheMenuChangesIt() {
        withDefaults { defaults in
            XCTAssertEqual(
                refreshScheduleState(environment: [:], defaults: defaults),
                RefreshScheduleState(
                    selection: .interval(defaultRefreshInterval),
                    note: nil,
                    interval: defaultRefreshInterval
                )
            )
            for choice in refreshScheduleChoices() {
                let state = applyingRefreshSchedule(choice.schedule, defaults: defaults)
                XCTAssertEqual(state.selection, choice.schedule)
                XCTAssertNil(state.note)
                if choice.schedule == .off {
                    XCTAssertNil(state.interval)
                }
                XCTAssertEqual(
                    refreshScheduleState(environment: [:], defaults: defaults).selection,
                    choice.schedule
                )
            }
        }
    }

    func testEnvironmentOverridesTheStoredChoiceWithoutSaving() {
        withDefaults { defaults in
            _ = applyingRefreshSchedule(.off, defaults: defaults)
            let state = refreshScheduleState(
                environment: ["QUOTAI_REFRESH_INTERVAL": "1h"],
                defaults: defaults
            )
            XCTAssertEqual(state.interval, 60 * 60)
            XCTAssertEqual(state.selection, .interval(60 * 60))
            XCTAssertEqual(storedRefreshSchedule(defaults: defaults), .off)
        }
    }

    func testWhitespaceEnvironmentUsesTheStoredChoice() {
        withDefaults { defaults in
            _ = applyingRefreshSchedule(.interval(5 * 60), defaults: defaults)
            let state = refreshScheduleState(
                environment: ["QUOTAI_REFRESH_INTERVAL": " \n"],
                defaults: defaults
            )
            XCTAssertEqual(state.selection, .interval(5 * 60))
            XCTAssertEqual(state.interval, 5 * 60)
        }
    }

    func testInvalidEnvironmentDoesNotReplaceTheStoredChoice() {
        withDefaults { defaults in
            _ = applyingRefreshSchedule(.interval(30 * 60), defaults: defaults)
            let state = refreshScheduleState(
                environment: ["QUOTAI_REFRESH_INTERVAL": "soon"],
                defaults: defaults
            )
            XCTAssertEqual(
                state,
                RefreshScheduleState(
                    selection: nil,
                    note: "Invalid QUOTAI_REFRESH_INTERVAL: soon",
                    interval: nil
                )
            )
            XCTAssertEqual(storedRefreshSchedule(defaults: defaults), .interval(30 * 60))
        }
    }

    func testUnknownStoredTokenFallsBackToFifteenMinutes() {
        withDefaults { defaults in
            defaults.set("weekly", forKey: refreshScheduleDefaultsKey)
            XCTAssertEqual(
                storedRefreshSchedule(defaults: defaults),
                .interval(defaultRefreshInterval)
            )
        }
    }

    func testMenuSelectionIsChecked() {
        guard case let .submenu(_, entries) = refreshScheduleSubmenu(selection: .interval(30 * 60)) else {
            return XCTFail("expected a submenu")
        }
        let checked = entries.compactMap { entry -> RefreshSchedule? in
            guard case let .option(_, action, true, true) = entry else { return nil }
            guard case let .setRefreshSchedule(schedule) = action else { return nil }
            return schedule
        }
        XCTAssertEqual(checked, [.interval(30.0 * 60)])
    }

    private func withDefaults(_ body: (UserDefaults) -> Void) {
        let name = "quotai-tests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        defer { defaults.removePersistentDomain(forName: name) }
        body(defaults)
    }
}

final class QuotaPathTests: XCTestCase {
    func testAugmentedPathPrependsHomebrewAndHomeBins() {
        XCTAssertEqual(
            augmentedPath(home: "/Users/kyo", current: "/usr/bin:/bin", workingDirectory: "/tmp"),
            "/opt/homebrew/bin:/usr/local/bin:/Users/kyo/.local/bin:/Users/kyo/bin:/usr/bin:/bin"
        )
    }

    func testAugmentedPathKeepsAnExistingEntryInPlace() {
        XCTAssertEqual(
            augmentedPath(home: "/Users/kyo", current: "/usr/bin:/opt/homebrew/bin", workingDirectory: "/tmp"),
            "/usr/local/bin:/Users/kyo/.local/bin:/Users/kyo/bin:/usr/bin:/opt/homebrew/bin"
        )
    }

    func testAugmentedPathIgnoresAnEmptyHome() {
        XCTAssertEqual(
            augmentedPath(home: "", current: "", workingDirectory: "/tmp"),
            "/opt/homebrew/bin:/usr/local/bin"
        )
    }

    func testAugmentedPathAnchorsRelativeEntries() {
        XCTAssertEqual(
            augmentedPath(home: "", current: "tools:/usr/bin", workingDirectory: "/tmp"),
            "/opt/homebrew/bin:/usr/local/bin:/tmp/tools:/usr/bin"
        )
    }

    func testLoginShellOutputIgnoresProfileText() {
        let output = "welcome\nQUOTAI_PATH:/usr/bin:/opt/homebrew/bin\n"
        XCTAssertEqual(pathFromLoginShellOutput(output), "/usr/bin:/opt/homebrew/bin")
        XCTAssertNil(pathFromLoginShellOutput("no marker\n"))
    }

    func testScriptOverrideDoesNotFallThrough() {
        let resolution = resolveQuotaScript(
            environment: ["QUOTAI_QUOTA_PY": "/missing/quota.py"],
            executablePath: "/Users/kyo/src/excalibur/vibe/quotai/macos/Quotai.app/Contents/MacOS/Quotai",
            workingDirectory: "/tmp",
            isFile: { $0 == "/Users/kyo/src/excalibur/vibe/quotai/quota.py" }
        )
        XCTAssertEqual(resolution, .overrideMissing("/missing/quota.py"))
    }

    func testScriptWalkFindsQuotaPyAboveTheApp() {
        let quota = "/Users/kyo/src/excalibur/vibe/quotai/quota.py"
        let resolution = resolveQuotaScript(
            environment: [:],
            executablePath: "/Users/kyo/src/excalibur/vibe/quotai/macos/Quotai.app/Contents/MacOS/Quotai",
            workingDirectory: "/tmp",
            isFile: { $0 == quota }
        )
        XCTAssertEqual(resolution, .found(quota))
    }

    func testBundledScriptInsideAppResourcesIsFoundAnywhere() {
        let bundled = "/Applications/Herdroom.app/Contents/Resources/quota.py"
        let resolution = resolveQuotaScript(
            environment: [:],
            executablePath: "/Applications/Herdroom.app/Contents/MacOS/Herdroom",
            workingDirectory: "/",
            isFile: { $0 == bundled }
        )
        XCTAssertEqual(resolution, .found(bundled))
    }

    func testBundledScriptTakesPrecedenceOverAncestorScript() {
        let bundled = "/Users/kyo/src/vibe/herdroom/macos/Herdroom.app/Contents/Resources/quota.py"
        let ancestor = "/Users/kyo/src/vibe/herdroom/quota.py"
        let resolution = resolveQuotaScript(
            environment: [:],
            executablePath: "/Users/kyo/src/vibe/herdroom/macos/Herdroom.app/Contents/MacOS/Herdroom",
            workingDirectory: "/tmp",
            isFile: { $0 == bundled || $0 == ancestor }
        )
        XCTAssertEqual(resolution, .found(bundled))
    }

    func testScriptOverrideWinsOverBundledScript() {
        let bundled = "/Applications/Herdroom.app/Contents/Resources/quota.py"
        let custom = "/tmp/custom/quota.py"
        let resolution = resolveQuotaScript(
            environment: ["QUOTAI_QUOTA_PY": custom],
            executablePath: "/Applications/Herdroom.app/Contents/MacOS/Herdroom",
            workingDirectory: "/",
            isFile: { $0 == bundled || $0 == custom }
        )
        XCTAssertEqual(resolution, .found(custom))
    }

    func testNonBundleBinaryDoesNotCheckSiblingResourcesDirectory() {
        let sibling = "/tmp/build/Resources/quota.py"
        let resolution = resolveQuotaScript(
            environment: [:],
            executablePath: "/tmp/build/debug/Herdroom",
            workingDirectory: "/",
            isFile: { $0 == sibling }
        )
        XCTAssertEqual(resolution, .notFound)
    }

    func testRelativeScriptOverrideUsesTheWorkingDirectory() {
        let script = "/tmp/scripts/quota.py"
        let resolution = resolveQuotaScript(
            environment: ["QUOTAI_QUOTA_PY": "scripts/quota.py"],
            executablePath: "/Applications/Quotai.app/Contents/MacOS/Quotai",
            workingDirectory: "/tmp",
            isFile: { $0 == script }
        )
        XCTAssertEqual(resolution, .found(script))
    }

    func testScriptWalkFallsBackToTheWorkingDirectory() {
        let quota = "/tmp/quotai/quota.py"
        let resolution = resolveQuotaScript(
            environment: [:],
            executablePath: "/Applications/Quotai.app/Contents/MacOS/Quotai",
            workingDirectory: "/tmp/quotai",
            isFile: { $0 == quota }
        )
        XCTAssertEqual(resolution, .found(quota))
    }

    func testScriptWalkDoesNotMatchOutsideAncestors() {
        let resolution = resolveQuotaScript(
            environment: [:],
            executablePath: "/Applications/Quotai.app/Contents/MacOS/Quotai",
            workingDirectory: "/tmp",
            isFile: { $0 == "/Users/kyo/quota.py" }
        )
        XCTAssertEqual(resolution, .notFound)
    }

    func testScriptWalkStopsAfterEightDirectories() {
        let quota = "/a/quota.py"
        let resolution = resolveQuotaScript(
            environment: [:],
            executablePath: "/a/b/c/d/e/f/g/h/i/Quotai",
            workingDirectory: "/tmp",
            isFile: { $0 == quota }
        )
        XCTAssertEqual(resolution, .notFound)
    }

    func testPythonOverrideMustBeExecutable() {
        XCTAssertEqual(
            resolvePython(
                environment: ["QUOTAI_PYTHON": "/missing/python3"],
                path: "/usr/bin",
                workingDirectory: "/tmp",
                isExecutable: { $0 == "/usr/bin/python3" }
            ),
            .overrideMissing("/missing/python3")
        )
    }

    func testRelativePythonOverrideUsesTheWorkingDirectory() {
        let python = "/tmp/tools/python3"
        let resolution = resolvePython(
            environment: ["QUOTAI_PYTHON": "tools/python3"],
            path: "/usr/bin",
            workingDirectory: "/tmp",
            isExecutable: { $0 == python }
        )
        XCTAssertEqual(resolution, .found(python))
    }

    func testPythonSearchUsesTheFirstExecutable() {
        let found = resolvePython(
            environment: [:],
            path: "/opt/homebrew/bin:/usr/bin",
            workingDirectory: "/tmp",
            isExecutable: { $0 == "/usr/bin/python3" }
        )
        XCTAssertEqual(found, .found("/usr/bin/python3"))
    }

    func testFindExecutableChecksAnEmptyPathEntry() {
        let found = findExecutable(named: "python3", path: ":/usr/bin", isExecutable: { $0 == "python3" })
        XCTAssertEqual(found, "python3")
    }

    func testParentDirectoryHandlesRepeatedSlashes() {
        XCTAssertEqual(parentDirectory("///"), "/")
        XCTAssertEqual(parentDirectory("/a/b///"), "/a")
    }

    func testEnvironmentWithOpenCodeGoKeyRespectsExistingEnvVars() {
        XCTAssertEqual(
            environmentWithOpenCodeGoKey(["OPENCODE_GO_API_KEY": "env-go"], keychainKey: "kc"),
            ["OPENCODE_GO_API_KEY": "env-go"]
        )
        XCTAssertEqual(
            environmentWithOpenCodeGoKey(["OPENCODE_API_KEY": "env-oc"], keychainKey: "kc"),
            ["OPENCODE_API_KEY": "env-oc"]
        )
        XCTAssertEqual(
            environmentWithOpenCodeGoKey(["OPENCODE_GO_API_KEY": "  "], keychainKey: " kc "),
            ["OPENCODE_GO_API_KEY": "kc"]
        )
        XCTAssertEqual(
            environmentWithOpenCodeGoKey([:], keychainKey: nil),
            [:]
        )
    }

    func testHasOpenCodeGoKeyChecksEnvKeychainAndAuthFiles() {
        let empty: (String) -> String? = { _ in nil }
        XCTAssertFalse(hasOpenCodeGoKey(environment: [:], hasKeychainKey: false, home: "/h", fileText: empty))
        XCTAssertTrue(hasOpenCodeGoKey(environment: ["OPENCODE_GO_API_KEY": "k"], hasKeychainKey: false, home: "/h", fileText: empty))
        XCTAssertTrue(hasOpenCodeGoKey(environment: ["OPENCODE_API_KEY": "k"], hasKeychainKey: false, home: "/h", fileText: empty))
        XCTAssertTrue(hasOpenCodeGoKey(environment: [:], hasKeychainKey: true, home: "/h", fileText: empty))
        XCTAssertTrue(hasOpenCodeGoKey(
            environment: ["XDG_CONFIG_HOME": "/cfg"],
            hasKeychainKey: false,
            home: "/h",
            fileText: { $0 == "/cfg/herdroom/opencode-go.key" ? "stored\n" : nil }
        ))
        XCTAssertTrue(hasOpenCodeGoKey(
            environment: ["XDG_DATA_HOME": "/data"],
            hasKeychainKey: false,
            home: "/h",
            fileText: { $0 == "/data/opencode/auth.json" ? #"{"opencode":{"key":"k"}}"# : nil }
        ))
        XCTAssertTrue(hasOpenCodeGoKey(
            environment: ["XDG_DATA_HOME": "/data"],
            hasKeychainKey: false,
            home: "/h",
            fileText: { $0 == "/data/opencode/auth.json" ? #"{"opencode":{"access":"tok"}}"# : nil }
        ))
        XCTAssertTrue(hasOpenCodeGoKey(
            environment: ["XDG_DATA_HOME": "/data"],
            hasKeychainKey: false,
            home: "/h",
            fileText: empty,
            hasOpenCodeDatabaseCredential: { $0 == "/data/opencode/opencode.db" }
        ))
        XCTAssertTrue(hasOpenCodeGoKey(
            environment: ["XDG_DATA_HOME": "/data"],
            hasKeychainKey: false,
            home: "/h",
            fileText: { $0 == "/data/opencode-console/credential.json" ? #"{"type":"oauth","access":"tok"}"# : nil }
        ))
        XCTAssertTrue(hasOpenCodeGoKey(
            environment: [:],
            hasKeychainKey: false,
            home: "/h",
            fileText: { $0 == "/h/.pi/agent/auth.json" ? #"{"opencode-go":{"key":"k"}}"# : nil }
        ))
    }
}

private let twoWindowJSON = """
[
  {"agent":"agy","window":"weekly","remaining":0.888759,"resets":"2026-12-09T08:21:09Z","detail":"Gemini Models"},
  {"agent":"agy","window":"5h","remaining":1,"resets":null,"detail":"Gemini Models"},
  {"agent":"codex","window":"5h","remaining":0.92,"resets":"2026-10-20T00:00:00Z","detail":"plus"},
  {"agent":"codex","window":"weekly","remaining":0.68,"resets":"2026-10-27T00:00:00Z","detail":"plus"},
  {"agent":"grok","window":"","remaining":null,"resets":null,"detail":"Usage limits are managed by your team."}
]
"""
