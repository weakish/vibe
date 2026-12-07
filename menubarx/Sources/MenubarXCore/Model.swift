import Foundation

public struct Settings: Codable, Equatable, Sendable {
    public var searchEngine: SearchEngine
    public var homepageURL: String
    public var defaultUserAgent: UserAgentPreset
    public var defaultSize: SizePreset
    public var appearance: Appearance
    public var openOnHover: Bool
    public var unloadWhenHidden: Bool
    public var hideAddressBarAfterNavigation: Bool
    public var bossKeyHides: Bool
    public var showBadge: Bool
    public var blocksAds: Bool
    public var proxy: ProxySettings
    public var dataStoreID: UUID
    public var launchAtLogin: Bool
    public var bartenderCompatibility: Bool

    public init(
        searchEngine: SearchEngine = .google,
        homepageURL: String = "",
        defaultUserAgent: UserAgentPreset = .safariIPhone,
        defaultSize: SizePreset = .iPhone,
        appearance: Appearance = .system,
        openOnHover: Bool = false,
        unloadWhenHidden: Bool = false,
        hideAddressBarAfterNavigation: Bool = true,
        bossKeyHides: Bool = true,
        showBadge: Bool = true,
        blocksAds: Bool = true,
        proxy: ProxySettings = ProxySettings(),
        dataStoreID: UUID = UUID(),
        launchAtLogin: Bool = false,
        bartenderCompatibility: Bool = false
    ) {
        self.searchEngine = searchEngine
        self.homepageURL = homepageURL
        self.defaultUserAgent = defaultUserAgent
        self.defaultSize = defaultSize
        self.appearance = appearance
        self.openOnHover = openOnHover
        self.unloadWhenHidden = unloadWhenHidden
        self.hideAddressBarAfterNavigation = hideAddressBarAfterNavigation
        self.bossKeyHides = bossKeyHides
        self.showBadge = showBadge
        self.blocksAds = blocksAds
        self.proxy = proxy
        self.dataStoreID = dataStoreID
        self.launchAtLogin = launchAtLogin
        self.bartenderCompatibility = bartenderCompatibility
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let fallback = Settings(dataStoreID: UUID(uuidString: "00000000-0000-4000-8000-000000000001")!)
        searchEngine = c.decode(SearchEngine.self, .searchEngine, fallback.searchEngine)
        homepageURL = c.decode(String.self, .homepageURL, fallback.homepageURL)
        defaultUserAgent = c.decode(UserAgentPreset.self, .defaultUserAgent, fallback.defaultUserAgent)
        defaultSize = c.decode(SizePreset.self, .defaultSize, fallback.defaultSize)
        appearance = c.decode(Appearance.self, .appearance, fallback.appearance)
        openOnHover = c.decode(Bool.self, .openOnHover, fallback.openOnHover)
        unloadWhenHidden = c.decode(Bool.self, .unloadWhenHidden, fallback.unloadWhenHidden)
        hideAddressBarAfterNavigation = c.decode(Bool.self, .hideAddressBarAfterNavigation, fallback.hideAddressBarAfterNavigation)
        bossKeyHides = c.decode(Bool.self, .bossKeyHides, fallback.bossKeyHides)
        showBadge = c.decode(Bool.self, .showBadge, fallback.showBadge)
        blocksAds = c.decode(Bool.self, .blocksAds, fallback.blocksAds)
        proxy = c.decode(ProxySettings.self, .proxy, fallback.proxy)
        dataStoreID = c.decode(UUID.self, .dataStoreID, UUID())
        launchAtLogin = c.decode(Bool.self, .launchAtLogin, fallback.launchAtLogin)
        bartenderCompatibility = c.decode(Bool.self, .bartenderCompatibility, fallback.bartenderCompatibility)
    }
}

public struct Bookmark: Codable, Equatable, Sendable, Identifiable {
    public var id: UUID
    public var title: String
    public var url: String
    public var iconText: String?

    public init(id: UUID = UUID(), title: String, url: String, iconText: String? = nil) {
        self.id = id
        self.title = title
        self.url = url
        self.iconText = iconText
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.decode(UUID.self, .id, UUID())
        title = c.decode(String.self, .title, "Bookmark")
        url = c.decode(String.self, .url, "")
        iconText = try c.decodeIfPresent(String.self, forKey: .iconText)
    }
}

public struct Rect: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public struct Tab: Codable, Equatable, Sendable, Identifiable {
    public var id: UUID
    public var address: String
    public var title: String
    public var iconText: String?
    public var userAgent: UserAgentPreset
    public var customUserAgent: String
    public var size: SizeChoice
    public var refreshSeconds: Int?
    public var pinned: Bool
    public var detached: Bool
    public var detachedFrame: Rect?
    public var showsAddressBar: Bool
    public var muted: Bool
    public var zoom: Double
    public var darkPage: Bool
    public var customCSS: String
    public var customJS: String
    public var hasUnseenChange: Bool

    public init(
        id: UUID = UUID(),
        address: String = "",
        title: String = "MenubarX",
        iconText: String? = "sf:globe",
        userAgent: UserAgentPreset = .safariIPhone,
        customUserAgent: String = "",
        size: SizeChoice = SizeChoice(preset: .iPhone),
        refreshSeconds: Int? = nil,
        pinned: Bool = false,
        detached: Bool = false,
        detachedFrame: Rect? = nil,
        showsAddressBar: Bool = false,
        muted: Bool = false,
        zoom: Double = 1,
        darkPage: Bool = false,
        customCSS: String = "",
        customJS: String = "",
        hasUnseenChange: Bool = false
    ) {
        self.id = id
        self.address = address
        self.title = title
        self.iconText = iconText
        self.userAgent = userAgent
        self.customUserAgent = customUserAgent
        self.size = size
        self.refreshSeconds = refreshSeconds
        self.pinned = pinned
        self.detached = detached
        self.detachedFrame = detachedFrame
        self.showsAddressBar = showsAddressBar
        self.muted = muted
        self.zoom = zoom
        self.darkPage = darkPage
        self.customCSS = customCSS
        self.customJS = customJS
        self.hasUnseenChange = hasUnseenChange
    }

    public var isLauncher: Bool {
        address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public var resolvedUserAgent: String {
        userAgentHeader(preset: userAgent, custom: customUserAgent)
    }

    public static func launcher(settings: Settings) -> Tab {
        Tab(
            userAgent: settings.defaultUserAgent,
            size: SizeChoice(preset: settings.defaultSize)
        )
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let fallback = Tab()
        id = c.decode(UUID.self, .id, UUID())
        address = c.decode(String.self, .address, fallback.address)
        title = c.decode(String.self, .title, fallback.title)
        iconText = try c.decodeIfPresent(String.self, forKey: .iconText)
        userAgent = c.decode(UserAgentPreset.self, .userAgent, fallback.userAgent)
        customUserAgent = c.decode(String.self, .customUserAgent, fallback.customUserAgent)
        size = c.decode(SizeChoice.self, .size, fallback.size)
        refreshSeconds = clampedRefresh(try c.decodeIfPresent(Int.self, forKey: .refreshSeconds) ?? nil)
        pinned = c.decode(Bool.self, .pinned, fallback.pinned)
        detached = c.decode(Bool.self, .detached, fallback.detached)
        detachedFrame = try c.decodeIfPresent(Rect.self, forKey: .detachedFrame)
        showsAddressBar = c.decode(Bool.self, .showsAddressBar, fallback.showsAddressBar)
        muted = c.decode(Bool.self, .muted, fallback.muted)
        zoom = c.decode(Double.self, .zoom, fallback.zoom)
        darkPage = c.decode(Bool.self, .darkPage, fallback.darkPage)
        customCSS = c.decode(String.self, .customCSS, fallback.customCSS)
        customJS = c.decode(String.self, .customJS, fallback.customJS)
        hasUnseenChange = c.decode(Bool.self, .hasUnseenChange, fallback.hasUnseenChange)
    }
}

public struct AppState: Codable, Equatable, Sendable {
    public var tabs: [Tab]
    public var bookmarks: [Bookmark]
    public var settings: Settings
    public var notificationPermissions: [String: WebNotificationPermission]

    public init(
        tabs: [Tab],
        bookmarks: [Bookmark],
        settings: Settings,
        notificationPermissions: [String: WebNotificationPermission] = [:]
    ) {
        self.tabs = tabs
        self.bookmarks = bookmarks
        self.settings = settings
        self.notificationPermissions = notificationPermissions
    }

    public static func fresh() -> AppState {
        let settings = Settings()
        return AppState(tabs: [Tab.launcher(settings: settings)], bookmarks: [], settings: settings)
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        settings = c.decode(Settings.self, .settings, Settings())
        bookmarks = c.decode([Bookmark].self, .bookmarks, [])
        tabs = c.decode([Tab].self, .tabs, [])
        if tabs.isEmpty {
            tabs = [Tab.launcher(settings: settings)]
        }
        let storedPermissions = c.decode([String: String].self, .notificationPermissions, [:])
        notificationPermissions = storedPermissions.compactMapValues(WebNotificationPermission.init(rawValue:))
    }

    public func tab(_ id: UUID) -> Tab? {
        tabs.first { $0.id == id }
    }

    public func isBookmarked(_ url: String) -> Bool {
        let key = bookmarkKey(url)
        return bookmarks.contains { bookmarkKey($0.url) == key }
    }

    @discardableResult
    public mutating func addTab(home: URL = URL(fileURLWithPath: "/")) -> Tab {
        var tab = Tab.launcher(settings: settings)
        if case .url(let address) = startTarget(settings: settings, home: home) {
            tab.address = address
            tab.title = URL(string: address)?.host ?? address
            tab.showsAddressBar = false
            tab.iconText = nil
        }
        tabs.append(tab)
        return tab
    }

    public mutating func closeTab(id: UUID) {
        tabs.removeAll { $0.id == id }
        if tabs.isEmpty {
            tabs = [Tab.launcher(settings: settings)]
        }
    }

    public mutating func moveTab(id: UUID, by delta: Int) {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return }
        let next = index + delta
        guard tabs.indices.contains(next) else { return }
        let tab = tabs.remove(at: index)
        tabs.insert(tab, at: next)
    }

    public mutating func updateTab(_ id: UUID, _ body: (inout Tab) -> Void) {
        guard let index = tabs.firstIndex(where: { $0.id == id }) else { return }
        body(&tabs[index])
    }

    @discardableResult
    public mutating func toggleBookmark(url: String, title: String) -> Bool {
        let key = bookmarkKey(url)
        if let index = bookmarks.firstIndex(where: { bookmarkKey($0.url) == key }) {
            bookmarks.remove(at: index)
            return false
        }
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        bookmarks.append(Bookmark(title: name.isEmpty ? url : name, url: url))
        return true
    }

    public mutating func removeBookmark(id: UUID) {
        bookmarks.removeAll { $0.id == id }
    }

    public func notificationPermission(for origin: String) -> WebNotificationPermission {
        notificationPermissions[origin] ?? .default
    }

    public mutating func setNotificationPermission(_ permission: WebNotificationPermission, origin: String) {
        if permission == .default {
            notificationPermissions.removeValue(forKey: origin)
        } else {
            notificationPermissions[origin] = permission
        }
    }
}

extension KeyedDecodingContainer {
    func decode<T: Decodable>(_ type: T.Type, _ key: Key, _ fallback: T) -> T {
        (try? decodeIfPresent(T.self, forKey: key)) ?? fallback
    }
}
