import Foundation
import XCTest
@testable import MenubarXCore

final class CoreTests: XCTestCase {
    func testFreshStateHasOneLauncher() {
        let state = AppState.fresh()
        XCTAssertEqual(state.tabs.count, 1)
        XCTAssertTrue(state.tabs[0].isLauncher)
        XCTAssertEqual(state.tabs[0].userAgent, .safariIPhone)
        XCTAssertEqual(state.tabs[0].size.preset, .iPhone)
        XCTAssertTrue(state.bookmarks.isEmpty)
        XCTAssertEqual(state.settings.searchEngine, .google)
        XCTAssertTrue(state.settings.blocksAds)
        XCTAssertTrue(state.settings.bossKeyHides)
        XCTAssertFalse(state.settings.unloadWhenHidden)
    }

    func testAddressInterpretation() {
        let home = URL(fileURLWithPath: "/Users/kyo")
        XCTAssertEqual(destination(for: "  ", engine: .google, home: home), .launcher)
        XCTAssertEqual(
            destination(for: "https://example.com/a", engine: .google, home: home),
            .url(URL(string: "https://example.com/a")!)
        )
        XCTAssertEqual(
            destination(for: "http://example.com", engine: .google, home: home),
            .url(URL(string: "http://example.com")!)
        )
        XCTAssertEqual(
            destination(for: "example.com/docs", engine: .google, home: home),
            .url(URL(string: "https://example.com/docs")!)
        )
        XCTAssertEqual(
            destination(for: "example.com?q=1#details", engine: .google, home: home),
            .url(URL(string: "https://example.com?q=1#details")!)
        )
        XCTAssertEqual(
            destination(for: "localhost:3000/app", engine: .google, home: home),
            .url(URL(string: "http://localhost:3000/app")!)
        )
        XCTAssertEqual(
            destination(for: "127.0.0.1:8080", engine: .google, home: home),
            .url(URL(string: "http://127.0.0.1:8080")!)
        )
        XCTAssertEqual(
            destination(for: "192.168.1.20:3000/x", engine: .google, home: home),
            .url(URL(string: "http://192.168.1.20:3000/x")!)
        )
        XCTAssertEqual(
            destination(for: "/tmp/notes.html", engine: .google, home: home),
            .url(URL(fileURLWithPath: "/tmp/notes.html"))
        )
        XCTAssertEqual(
            destination(for: "~/notes.html", engine: .google, home: home),
            .url(URL(fileURLWithPath: "/Users/kyo/notes.html"))
        )
        XCTAssertEqual(
            destination(for: "file:///tmp/a.txt", engine: .google, home: home),
            .url(URL(string: "file:///tmp/a.txt")!)
        )
        let search = destination(for: "menu bar browser", engine: .duckDuckGo, home: home)
        XCTAssertEqual(search, .search(URL(string: "https://duckduckgo.com/?q=menu%20bar%20browser")!))
        XCTAssertEqual(
            destination(for: "chatgpt", engine: .bing, home: home),
            .search(URL(string: "https://www.bing.com/search?q=chatgpt")!)
        )
        XCTAssertEqual(
            destination(for: "localhost port", engine: .google, home: home),
            .search(URL(string: "https://www.google.com/search?q=localhost%20port")!)
        )
        XCTAssertEqual(
            destination(for: "localhosting", engine: .google, home: home),
            .search(URL(string: "https://www.google.com/search?q=localhosting")!)
        )
    }

    func testSearchEncodesReservedCharacters() {
        let url = searchURL(engine: .google, query: "a&b=c")
        XCTAssertEqual(url.absoluteString, "https://www.google.com/search?q=a%26b%3Dc")
    }

    func testUserAgentsAreDistinct() throws {
        let presets = UserAgentPreset.allCases.filter { $0 != .custom }
        let headers = Set(presets.map(\.builtIn))
        XCTAssertEqual(headers.count, presets.count)
        for header in headers {
            XCTAssertTrue(header.hasPrefix("Mozilla/5.0"))
        }
        XCTAssertEqual(userAgentHeader(preset: .custom, custom: "  Agent/1  "), "Agent/1")
        XCTAssertTrue(userAgentHeader(preset: .custom, custom: " ").contains("Safari"))
        XCTAssertEqual(userAgent(matching: .iPhone), .safariIPhone)
        XCTAssertEqual(userAgent(matching: .desktop), .safariMac)
        XCTAssertEqual(userAgent(matching: .kindle), .kindle)
        XCTAssertNil(userAgent(matching: .custom))
    }

    func testSizesAndZoomAndRefresh() {
        XCTAssertEqual(SizePreset.iPhone.builtIn?.width, 390)
        XCTAssertEqual(SizePreset.iPhone.builtIn?.height, 844)
        XCTAssertEqual(SizePreset.desktop.builtIn?.width, 1024)
        XCTAssertNil(SizePreset.custom.builtIn)
        let custom = SizeChoice(preset: .custom, customWidth: 10, customHeight: 10)
        XCTAssertEqual(custom.dimensions().width, 240)
        XCTAssertEqual(custom.dimensions().height, 200)
        XCTAssertNil(clampedRefresh(nil))
        XCTAssertNil(clampedRefresh(0))
        XCTAssertEqual(clampedRefresh(1), 1)
        XCTAssertEqual(clampedRefresh(9999), 1800)
        XCTAssertEqual(steppedZoom(1, delta: 0.1), 1.1)
        XCTAssertEqual(steppedZoom(0.5, delta: -0.2), 0.5)
        XCTAssertEqual(steppedZoom(3, delta: 0.2), 3)
    }

    func testPanelStaysOnScreen() {
        let visible = Box(x: 0, y: 0, width: 1440, height: 820)
        let centered = placedPanel(
            button: Box(x: 1000, y: 800, width: 24, height: 24),
            size: (390, 700),
            visible: visible
        )
        XCTAssertEqual(centered.width, 390)
        XCTAssertEqual(centered.height, 700)
        XCTAssertEqual(centered.x, 817)
        XCTAssertEqual(centered.y, 96)

        let left = placedPanel(
            button: Box(x: 10, y: 800, width: 24, height: 24),
            size: (390, 700),
            visible: visible
        )
        XCTAssertEqual(left.x, 8)

        let right = placedPanel(
            button: Box(x: 1400, y: 800, width: 24, height: 24),
            size: (390, 700),
            visible: visible
        )
        XCTAssertEqual(right.x, 1042)

        let tall = placedPanel(
            button: Box(x: 400, y: 100, width: 24, height: 24),
            size: (390, 2000),
            visible: visible
        )
        XCTAssertEqual(tall.height, 804)
        XCTAssertEqual(tall.y, 8)
    }

    func testBartenderCompatibilityAnchorsAParkedIconToThePointer() throws {
        XCTAssertFalse(Settings().bartenderCompatibility)
        let legacy = try JSONDecoder().decode(Settings.self, from: Data(#"{"searchEngine":"google"}"#.utf8))
        XCTAssertFalse(legacy.bartenderCompatibility)

        let parked = Box(x: -9054, y: 1080, width: 34, height: 24)
        let pointer = Box(x: 1200, y: 890, width: 1, height: 1)
        let screens = [Box(x: 0, y: 0, width: 1440, height: 900)]
        XCTAssertFalse(frameIntersectsAnyScreen(parked, screens: screens))
        XCTAssertEqual(
            panelAnchor(button: parked, pointer: pointer, screens: screens, bartenderCompatibility: false),
            parked
        )
        XCTAssertEqual(
            panelAnchor(button: parked, pointer: pointer, screens: screens, bartenderCompatibility: true),
            pointer
        )

        let onManagerBar = Box(x: 800, y: 860, width: 24, height: 24)
        XCTAssertTrue(frameIntersectsAnyScreen(onManagerBar, screens: screens))
        XCTAssertEqual(
            panelAnchor(button: onManagerBar, pointer: pointer, screens: screens, bartenderCompatibility: true),
            onManagerBar
        )
        XCTAssertFalse(frameIntersectsAnyScreen(Box(x: 10, y: 10, width: 0, height: 24), screens: screens))
        XCTAssertFalse(frameIntersectsAnyScreen(parked, screens: []))
    }

    func testTabsBookmarksAndHomepage() {
        var state = AppState.fresh()
        let first = state.tabs[0].id
        state.settings.homepageURL = "https://example.com"
        let added = state.addTab()
        XCTAssertEqual(added.address, "https://example.com")
        XCTAssertEqual(state.tabs.count, 2)
        state.moveTab(id: added.id, by: -1)
        XCTAssertEqual(state.tabs[0].id, added.id)
        state.moveTab(id: added.id, by: -1)
        XCTAssertEqual(state.tabs[0].id, added.id)
        XCTAssertTrue(state.toggleBookmark(url: "https://Example.com/docs/", title: "Docs"))
        XCTAssertTrue(state.isBookmarked("https://example.com/docs"))
        XCTAssertFalse(state.toggleBookmark(url: "https://example.com/docs", title: "Docs"))
        XCTAssertTrue(state.bookmarks.isEmpty)
        state.closeTab(id: first)
        state.closeTab(id: added.id)
        XCTAssertEqual(state.tabs.count, 1)
        XCTAssertTrue(state.tabs[0].isLauncher)
    }

    func testBookmarkKeyDropsTrailingSlashAndFragment() {
        XCTAssertEqual(
            bookmarkKey("https://Example.com/docs/"),
            bookmarkKey("https://example.com/docs")
        )
        XCTAssertNotEqual(
            bookmarkKey("https://example.com/a?x=1"),
            bookmarkKey("https://example.com/a")
        )
        XCTAssertEqual(
            bookmarkKey("https://example.com/docs#section"),
            bookmarkKey("https://example.com/docs")
        )
        XCTAssertEqual(
            bookmarkKey("https://example.com/"),
            bookmarkKey("https://example.com")
        )
        XCTAssertNotEqual(
            bookmarkKey("http://localhost:3000"),
            bookmarkKey("http://localhost:8080")
        )
        XCTAssertNotEqual(
            bookmarkKey("https://example.com/a%2F"),
            bookmarkKey("https://example.com/a/")
        )
    }

    func testGlyphFaviconAndDownloads() {
        XCTAssertEqual(statusGlyph(iconText: "sf:star.fill", title: "T", address: ""), .symbol("star.fill"))
        XCTAssertEqual(statusGlyph(iconText: "🚀", title: "T", address: ""), .text("🚀"))
        XCTAssertEqual(statusGlyph(iconText: nil, title: "MenubarX", address: "https://example.com"), .letter("E"))
        XCTAssertEqual(statusGlyph(iconText: "  ", title: "news", address: ""), .letter("N"))

        let page = URL(string: "https://example.com/a/b")!
        let icons = faviconCandidates(page: page, hint: "/icon.png")
        XCTAssertEqual(icons.map(\.absoluteString), [
            "https://example.com/icon.png",
            "https://example.com/favicon.ico",
        ])
        XCTAssertEqual(faviconCandidates(page: page, hint: " ").map(\.absoluteString), [
            "https://example.com/favicon.ico",
        ])

        let existing: Set<String> = ["report.pdf"]
        let first = downloadURL(directory: URL(fileURLWithPath: "/tmp"), suggested: "a/report.pdf") { url in
            existing.contains(url.lastPathComponent)
        }
        XCTAssertEqual(first.lastPathComponent, "report 2.pdf")
        let fresh = downloadURL(directory: URL(fileURLWithPath: "/tmp"), suggested: "../") { _ in false }
        XCTAssertEqual(fresh.lastPathComponent, "download")
    }

    func testAdBlockRulesParse() throws {
        let data = Data(AdBlock.ruleListJSON().utf8)
        let rules = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
        XCTAssertEqual(rules.count, AdBlock.hosts.count)
        let trigger = try XCTUnwrap(rules[0]["trigger"] as? [String: Any])
        let filter = try XCTUnwrap(trigger["url-filter"] as? String)
        XCTAssertTrue(filter.contains("doubleclick\\.net"))
        XCTAssertEqual(trigger["load-type"] as? [String], ["third-party"])
    }

    func testStateRoundTripAndDefaults() throws {
        var state = AppState.fresh()
        state.settings.proxy = ProxySettings(kind: .socks5, host: "127.0.0.1", port: 9050, username: "u", password: "secret")
        state.settings.homepageURL = "notes.example"
        XCTAssertEqual(startTarget(settings: state.settings), .url("https://notes.example"))
        XCTAssertEqual(state.settings.proxy.validated()?.port, 9050)
        XCTAssertNil(ProxySettings(kind: .http, host: " ", port: 80).validated())
        XCTAssertNil(ProxySettings(kind: .off, host: "h", port: 1).validated())

        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let url = StateStore.fileURL(in: directory)
        XCTAssertTrue(try StateStore.load(from: url).tabs[0].isLauncher)
        try StateStore.save(state, to: url)
        let loaded = try StateStore.load(from: url)
        XCTAssertEqual(loaded.settings.proxy.password, "secret")
        XCTAssertEqual(loaded.tabs[0].id, state.tabs[0].id)
        let mode = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber
        XCTAssertEqual(mode?.uint16Value, 0o600)

        let partial = directory.appendingPathComponent("partial.json")
        try Data(#"{"tabs":[{"address":"https://example.com","title":"Ex"}]}"#.utf8).write(to: partial)
        let decoded = try StateStore.load(from: partial)
        XCTAssertEqual(decoded.tabs.count, 1)
        XCTAssertEqual(decoded.tabs[0].address, "https://example.com")
        XCTAssertEqual(decoded.tabs[0].title, "Ex")
        XCTAssertEqual(decoded.tabs[0].zoom, 1)
        XCTAssertEqual(decoded.settings.searchEngine, .google)

        let broken = directory.appendingPathComponent("broken.json")
        try Data("{".utf8).write(to: broken)
        XCTAssertThrowsError(try StateStore.load(from: broken)) { error in
            XCTAssertEqual(error as? StateStoreError, .corrupt)
        }
    }

    func testWebNotificationPermissionAndDelivery() throws {
        XCTAssertEqual(notificationOrigin(of: "https://Example.com/a"), "https://example.com")
        XCTAssertEqual(notificationOrigin(of: "https://example.com:8443/a"), "https://example.com:8443")
        XCTAssertEqual(notificationOrigin(of: "http://localhost:3000/x"), "http://localhost:3000")
        XCTAssertEqual(notificationOrigin(of: "http://127.0.0.1/"), "http://127.0.0.1")
        XCTAssertEqual(notificationOrigin(of: "http://[::1]/"), "http://[::1]")
        XCTAssertEqual(notificationOrigin(scheme: "http", host: "[::1]", port: 3000), "http://[::1]:3000")
        XCTAssertEqual(notificationOrigin(scheme: "http", host: "::1", port: 3000), "http://[::1]:3000")
        XCTAssertNil(notificationOrigin(of: "http://example.com/"))
        XCTAssertNil(notificationOrigin(of: "file:///tmp/a.html"))

        XCTAssertEqual(storedNotificationPermission([:], origin: nil), .denied)
        XCTAssertEqual(storedNotificationPermission([:], origin: "https://example.com"), .default)
        XCTAssertEqual(
            storedNotificationPermission(["https://example.com": .granted], origin: "https://example.com"),
            .granted
        )
        XCTAssertEqual(decidedNotificationPermission(current: .granted, allow: false), .granted)
        XCTAssertEqual(decidedNotificationPermission(current: .denied, allow: true), .denied)
        XCTAssertEqual(decidedNotificationPermission(current: .default, allow: true), .granted)
        XCTAssertEqual(decidedNotificationPermission(current: .default, allow: false), .denied)

        XCTAssertEqual(
            webNotificationDelivery(
                origin: "https://example.com",
                permission: .granted,
                title: "  Hi  ",
                body: "There",
                tag: "t",
                note: "1"
            ),
            .deliver(title: "Hi", body: "There", tag: "t", note: "1")
        )
        XCTAssertEqual(
            webNotificationDelivery(origin: "https://example.com", permission: .denied, title: "Hi", body: "", tag: "", note: "1"),
            .denied
        )
        XCTAssertEqual(
            webNotificationDelivery(origin: nil, permission: .granted, title: "Hi", body: "", tag: "", note: "1"),
            .insecure
        )
        XCTAssertEqual(
            webNotificationDelivery(origin: "https://example.com", permission: .granted, title: "   ", body: "x", tag: "", note: "1"),
            .blank
        )
        let long = String(repeating: "a", count: 200)
        guard case .deliver(let title, _, _, _) = webNotificationDelivery(
            origin: "https://example.com",
            permission: .granted,
            title: long,
            body: "",
            tag: "",
            note: "1"
        ) else {
            return XCTFail("expected a delivery")
        }
        XCTAssertEqual(title.count, 120)

        XCTAssertEqual(parseWebNotificationCommand(["kind": "request"]), .request)
        XCTAssertEqual(
            parseWebNotificationCommand(["kind": "show", "title": "Hi", "body": "B", "tag": "t", "note": "4"]),
            .show(title: "Hi", body: "B", tag: "t", note: "4")
        )
        XCTAssertNil(parseWebNotificationCommand(["kind": "nope"]))
        XCTAssertEqual(
            notificationIdentifier(origin: "https://example.com", tag: "mail"),
            "tag:https://example.com\nmail"
        )
        XCTAssertNotEqual(
            notificationIdentifier(origin: "https://example.com", tag: ""),
            notificationIdentifier(origin: "https://example.com", tag: "")
        )

        let script = notificationBridgeScript(permissions: [
            "https://b.example": .granted,
            "https://a.example": .denied,
        ])
        XCTAssertTrue(script.contains("\"https://a.example\":\"denied\""))
        XCTAssertTrue(script.contains("\"https://b.example\":\"granted\""))
        XCTAssertTrue(script.contains("\"menubarxNotification\""))
        XCTAssertTrue(script.contains("window.Notification = NotificationBridge"))
        XCTAssertTrue(script.contains("prototype.showNotification"))
        let deniedAt = try XCTUnwrap(script.range(of: "\"https://a.example\""))
        let grantedAt = try XCTUnwrap(script.range(of: "\"https://b.example\""))
        XCTAssertLessThan(deniedAt.lowerBound, grantedAt.lowerBound)

        var state = AppState.fresh()
        XCTAssertEqual(state.notificationPermission(for: "https://example.com"), .default)
        state.setNotificationPermission(.granted, origin: "https://example.com")
        state.setNotificationPermission(.default, origin: "https://example.com")
        XCTAssertTrue(state.notificationPermissions.isEmpty)
        state.setNotificationPermission(.granted, origin: "https://example.com")
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let url = StateStore.fileURL(in: directory)
        try StateStore.save(state, to: url)
        let loaded = try StateStore.load(from: url)
        XCTAssertEqual(loaded.notificationPermission(for: "https://example.com"), .granted)

        let partial = directory.appendingPathComponent("permissions.json")
        let json = #"{"notificationPermissions":{"https://example.com":"nope","https://ok.example":"denied"}}"#
        try Data(json.utf8).write(to: partial)
        let decoded = try StateStore.load(from: partial)
        XCTAssertEqual(decoded.notificationPermissions, ["https://ok.example": .denied])
    }

    func testCatalogPointsAtWebPages() {
        XCTAssertGreaterThanOrEqual(Catalog.apps.count, 16)
        for app in Catalog.apps {
            XCTAssertNotNil(URL(string: app.url)?.host)
            XCTAssertFalse(app.symbol.isEmpty)
            XCTAssertFalse(app.name.isEmpty)
        }
    }
}
