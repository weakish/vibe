import Foundation

public enum InterfaceSize: String, Equatable, Sendable, Hashable {
    case regular
    case large
}

public struct StageEffects: Equatable, Sendable {
    public var hideIcons: Bool
    public var background: StageBackground
    public var hideMenuBar: Bool
    public var hiddenMenuItemIDs: [String]
    public var tuckBeforeIcon: Bool
    public var mode: DisplayMode?

    public init(
        hideIcons: Bool,
        background: StageBackground,
        hideMenuBar: Bool,
        hiddenMenuItemIDs: [String],
        tuckBeforeIcon: Bool,
        mode: DisplayMode?
    ) {
        self.hideIcons = hideIcons
        self.background = background
        self.hideMenuBar = hideMenuBar
        self.hiddenMenuItemIDs = hiddenMenuItemIDs
        self.tuckBeforeIcon = tuckBeforeIcon
        self.mode = mode
    }
}

public struct StageConfig: Equatable, Sendable {
    public var hideIcons: Bool
    public var background: StageBackground
    public var hideMenuBar: Bool
    public var hiddenMenuItemIDs: [String]
    public var tuckBeforeIcon: Bool
    public var mode: DisplayMode?
    public var interfaceSize: InterfaceSize
    public var showDockIcon: Bool
    public var launchAtLogin: Bool

    public static let idle = StageConfig(
        hideIcons: true,
        background: .color("F5F5F7"),
        hideMenuBar: false,
        hiddenMenuItemIDs: [],
        tuckBeforeIcon: false,
        mode: nil,
        interfaceSize: .regular,
        showDockIcon: false,
        launchAtLogin: false
    )

    public init(
        hideIcons: Bool,
        background: StageBackground,
        hideMenuBar: Bool,
        hiddenMenuItemIDs: [String],
        tuckBeforeIcon: Bool,
        mode: DisplayMode?,
        interfaceSize: InterfaceSize,
        showDockIcon: Bool,
        launchAtLogin: Bool
    ) {
        self.hideIcons = hideIcons
        self.background = background
        self.hideMenuBar = hideMenuBar
        self.hiddenMenuItemIDs = hiddenMenuItemIDs
        self.tuckBeforeIcon = tuckBeforeIcon
        self.mode = mode
        self.interfaceSize = interfaceSize
        self.showDockIcon = showDockIcon
        self.launchAtLogin = launchAtLogin
    }

    public var effects: StageEffects {
        StageEffects(
            hideIcons: hideIcons,
            background: background,
            hideMenuBar: hideMenuBar,
            hiddenMenuItemIDs: hiddenMenuItemIDs.sorted(),
            tuckBeforeIcon: tuckBeforeIcon,
            mode: mode
        )
    }
}

extension StageConfig: Codable {
    private enum Keys: String, CodingKey {
        case hideIcons
        case background
        case hideMenuBar
        case hiddenMenuItemIDs
        case tuckBeforeIcon
        case mode
        case interfaceSize
        case showDockIcon
        case launchAtLogin
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: Keys.self)
        try container.encode(hideIcons, forKey: .hideIcons)
        try container.encode(background, forKey: .background)
        try container.encode(hideMenuBar, forKey: .hideMenuBar)
        try container.encode(hiddenMenuItemIDs, forKey: .hiddenMenuItemIDs)
        try container.encode(tuckBeforeIcon, forKey: .tuckBeforeIcon)
        try container.encodeIfPresent(mode, forKey: .mode)
        try container.encode(interfaceSize.rawValue, forKey: .interfaceSize)
        try container.encode(showDockIcon, forKey: .showDockIcon)
        try container.encode(launchAtLogin, forKey: .launchAtLogin)
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        let fallback = StageConfig.idle
        hideIcons = try container.decodeIfPresent(Bool.self, forKey: .hideIcons) ?? fallback.hideIcons
        background = try container.decodeIfPresent(StageBackground.self, forKey: .background) ?? fallback.background
        hideMenuBar = try container.decodeIfPresent(Bool.self, forKey: .hideMenuBar) ?? fallback.hideMenuBar
        hiddenMenuItemIDs = try container.decodeIfPresent([String].self, forKey: .hiddenMenuItemIDs) ?? []
        tuckBeforeIcon = try container.decodeIfPresent(Bool.self, forKey: .tuckBeforeIcon) ?? false
        mode = try container.decodeIfPresent(DisplayMode.self, forKey: .mode)
        let size = try container.decodeIfPresent(String.self, forKey: .interfaceSize) ?? ""
        interfaceSize = InterfaceSize(rawValue: size) ?? .regular
        showDockIcon = try container.decodeIfPresent(Bool.self, forKey: .showDockIcon) ?? false
        launchAtLogin = try container.decodeIfPresent(Bool.self, forKey: .launchAtLogin) ?? false
    }
}

public struct SavedDisplay: Equatable, Sendable, Codable {
    public var displayUUID: String?
    public var vendor: UInt32
    public var model: UInt32
    public var serial: UInt32
    public var frame: DeskRect
    public var mode: DisplayMode

    public init(
        vendor: UInt32,
        model: UInt32,
        serial: UInt32,
        frame: DeskRect,
        mode: DisplayMode,
        displayUUID: String? = nil
    ) {
        self.displayUUID = displayUUID
        self.vendor = vendor
        self.model = model
        self.serial = serial
        self.frame = frame
        self.mode = mode
    }
}

public struct SavedWallpaper: Equatable, Sendable, Codable {
    public var displayUUID: String?
    public var vendor: UInt32
    public var model: UInt32
    public var serial: UInt32
    public var frame: DeskRect
    public var path: String
    public var scalingRaw: Int?
    public var clips: Bool?

    public init(
        vendor: UInt32,
        model: UInt32,
        serial: UInt32,
        frame: DeskRect,
        path: String,
        scalingRaw: Int?,
        clips: Bool?,
        displayUUID: String? = nil
    ) {
        self.displayUUID = displayUUID
        self.vendor = vendor
        self.model = model
        self.serial = serial
        self.frame = frame
        self.path = path
        self.scalingRaw = scalingRaw
        self.clips = clips
    }
}

public struct SavedWindow: Equatable, Sendable, Codable {
    public var windowID: UInt32
    public var pid: Int32
    public var title: String
    public var owner: String
    public var frame: DeskRect
    public var wasMinimized: Bool
    public var weMinimized: Bool

    public init(
        windowID: UInt32,
        pid: Int32,
        title: String,
        owner: String,
        frame: DeskRect,
        wasMinimized: Bool,
        weMinimized: Bool
    ) {
        self.windowID = windowID
        self.pid = pid
        self.title = title
        self.owner = owner
        self.frame = frame
        self.wasMinimized = wasMinimized
        self.weMinimized = weMinimized
    }
}

public struct SavedMenuItem: Equatable, Sendable, Codable {
    public var windowID: UInt32
    public var pid: Int32
    public var owner: String
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    /// True when a move may have changed this item and recovery should restore it.
    public var moved: Bool

    public init(
        windowID: UInt32,
        pid: Int32,
        owner: String,
        x: Double,
        y: Double,
        width: Double,
        height: Double,
        moved: Bool
    ) {
        self.windowID = windowID
        self.pid = pid
        self.owner = owner
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.moved = moved
    }
}

/// Written before the desktop changes. A later launch restores it if the app
/// quit without putting the desktop back.
public struct StageJournal: Equatable, Sendable {
    public var staged: Bool
    public var applied: StageConfig
    public var displays: [SavedDisplay]
    public var wallpapers: [SavedWallpaper]
    public var windows: [SavedWindow]
    public var menuItems: [SavedMenuItem]

    public static let empty = StageJournal(
        staged: false,
        applied: .idle,
        displays: [],
        wallpapers: [],
        windows: [],
        menuItems: []
    )

    public init(
        staged: Bool,
        applied: StageConfig,
        displays: [SavedDisplay],
        wallpapers: [SavedWallpaper],
        windows: [SavedWindow],
        menuItems: [SavedMenuItem]
    ) {
        self.staged = staged
        self.applied = applied
        self.displays = displays
        self.wallpapers = wallpapers
        self.windows = windows
        self.menuItems = menuItems
    }

    /// Marks the journal staged without replacing the captured baselines.
    public func withApplied(_ config: StageConfig) -> StageJournal {
        var copy = self
        copy.staged = true
        copy.applied = config
        return copy
    }
}

extension StageJournal: Codable {
    private enum Keys: String, CodingKey {
        case staged
        case applied
        case displays
        case wallpapers
        case windows
        case menuItems
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: Keys.self)
        try container.encode(staged, forKey: .staged)
        try container.encode(applied, forKey: .applied)
        try container.encode(displays, forKey: .displays)
        try container.encode(wallpapers, forKey: .wallpapers)
        try container.encode(windows, forKey: .windows)
        try container.encode(menuItems, forKey: .menuItems)
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        staged = try container.decodeIfPresent(Bool.self, forKey: .staged) ?? false
        applied = try container.decodeIfPresent(StageConfig.self, forKey: .applied) ?? .idle
        displays = try container.decodeIfPresent([SavedDisplay].self, forKey: .displays) ?? []
        wallpapers = try container.decodeIfPresent([SavedWallpaper].self, forKey: .wallpapers) ?? []
        windows = try container.decodeIfPresent([SavedWindow].self, forKey: .windows) ?? []
        menuItems = try container.decodeIfPresent([SavedMenuItem].self, forKey: .menuItems) ?? []
    }
}
