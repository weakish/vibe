import AppKit
import Combine
import DeskMopCore
import os
import ServiceManagement

private let stageLog = Logger(subsystem: "dev.local.deskmop", category: "stage")
private let terminationReason = "DeskMop is staging the desktop"

@MainActor
final class AppModel: ObservableObject {
    @Published var config: StageConfig
    @Published var staged = false
    @Published var lastError: String?
    @Published var windows: [ListedWindow] = []
    @Published var menuItems: [MenuBarItem] = []
    @Published var tiles: [CatalogTile] = []
    @Published var accessibilityTrusted = false

    var onChromeChange: (() -> Void)?
    var presentPanel: (() -> Void)?

    private var journal: StageJournal = .empty
    private var journalLoaded = false
    private var applying = false
    private var terminationHeld = false
    private var wallpaperWork: DispatchWorkItem?
    private var menuWork: DispatchWorkItem?
    private var coveredMenuItems: [MenuBarItem] = []
    private let curtain = CurtainController()

    init() {
        config = ConfigStore.load()
    }

    func start() {
        if loadJournal() {
            recoverIfNeeded()
        }
        refreshSystem()
        applyDock()
        observeSystem()
        onChromeChange?()
    }

    func turnOn() {
        guard !staged, journalLoaded || loadJournal() else {
            return
        }
        if journal.staged || journalHasBaseline {
            let problems = finishRestoration()
            if !problems.isEmpty {
                lastError = problems.joined(separator: " ")
                return
            }
        }
        staged = true
        holdTermination(true)
        do {
            try applyEffects(immediateWallpaper: true, repackMenu: true)
            try saveJournal { $0 = $0.withApplied(config) }
            lastError = nil
        } catch {
            stageLog.error("stage failed: \(describe(error), privacy: .public)")
            wallpaperWork?.cancel()
            menuWork?.cancel()
            staged = false
            onChromeChange?()
            curtain.hideAll()
            lastError = ([describe(error)] + finishRestoration()).joined(separator: " ")
            holdTermination(false)
        }
        onChromeChange?()
        applyDock()
    }

    func turnOff() {
        guard staged || journal.staged || journalHasBaseline else {
            curtain.hideAll()
            onChromeChange?()
            return
        }
        wallpaperWork?.cancel()
        menuWork?.cancel()
        staged = false
        onChromeChange?()
        curtain.hideAll()
        let problems = finishRestoration()
        lastError = problems.isEmpty ? nil : problems.joined(separator: " ")
        holdTermination(false)
        applyDock()
        onChromeChange?()
    }

    func update(_ body: (inout StageConfig) -> Void) {
        let previous = config
        var next = config
        body(&next)
        do {
            try ConfigStore.save(next)
        } catch {
            lastError = describe(error)
            return
        }
        config = next
        if previous.launchAtLogin != next.launchAtLogin {
            applyLogin()
        }
        if previous.showDockIcon != next.showDockIcon {
            applyDock()
        }
        if previous.interfaceSize != next.interfaceSize {
            reloadTiles()
        }
        guard staged, previous.effects != next.effects || journal.applied.effects != next.effects else {
            onChromeChange?()
            applyDock()
            return
        }
        let applied = journal.applied
        let colorTweak = isColor(previous.background) && isColor(next.background)
        let repackMenu = applied.hiddenMenuItemIDs != next.hiddenMenuItemIDs
            || applied.tuckBeforeIcon != next.tuckBeforeIcon
            || applied.mode != next.mode
        do {
            try applyEffects(immediateWallpaper: !colorTweak, repackMenu: repackMenu)
            try saveJournal { $0 = $0.withApplied(config) }
            lastError = nil
        } catch {
            stageLog.error("reapply failed: \(describe(error), privacy: .public)")
            lastError = describe(error)
        }
        onChromeChange?()
        applyDock()
    }

    func select(mode: DisplayMode?) {
        update { $0.mode = mode }
    }

    func setMenuItem(_ id: String, hidden: Bool) {
        update { config in
            var ids = Set(config.hiddenMenuItemIDs)
            if hidden {
                ids.insert(id)
            } else {
                ids.remove(id)
            }
            config.hiddenMenuItemIDs = ids.sorted()
        }
    }

    func place(_ window: ListedWindow, slot: WindowSlot) {
        do {
            guard WindowArranger.isTrusted() else {
                lastError = StageError.accessibility.description
                WindowArranger.prompt()
                accessibilityTrusted = WindowArranger.isTrusted()
                return
            }
            try WindowArranger.place(window, slot: slot) { undo in
                if staged, !journal.windows.contains(where: { $0.windowID == undo.windowID && $0.pid == undo.pid }) {
                    try saveJournal { $0.windows.append(undo) }
                }
            }
            lastError = nil
            refreshWindows()
        } catch {
            lastError = describe(error)
        }
    }

    func refreshSystem() {
        accessibilityTrusted = WindowArranger.isTrusted()
        reloadTiles()
        refreshWindows()
        refreshMenuItems()
    }

    private var journalHasBaseline: Bool {
        !journal.displays.isEmpty || !journal.wallpapers.isEmpty || !journal.windows.isEmpty || !journal.menuItems.isEmpty
    }

    private func applyEffects(immediateWallpaper: Bool, repackMenu: Bool) throws {
        applying = true
        defer { applying = false }
        if repackMenu {
            try requireRestored(restoreMenuItems())
        }
        try syncResolution()
        try syncWallpaper(immediate: immediateWallpaper)
        syncCurtain()
        try syncMenuBar(repack: repackMenu)
    }

    private func syncResolution() throws {
        guard let requested = config.mode else {
            try requireRestored(restoreDisplays())
            return
        }
        guard let screen = ScreenMatch.primary else {
            throw StageError.noDisplay
        }
        if let current = DisplayController.currentMode(of: screen), current.matches(requested) {
            return
        }
        try requireRestored(restoreWindows())
        guard let displayID = ScreenMatch.displayID(of: screen) else {
            throw StageError.noDisplay
        }
        if !journal.displays.contains(where: {
            DisplayController.screen(for: $0).flatMap { ScreenMatch.displayID(of: $0) } == displayID
        }) {
            guard let saved = DisplayController.saved(for: screen) else {
                throw StageError.missingDisplayBaseline
            }
            try saveJournal { $0.displays.append(saved) }
        }
        try DisplayController.apply(requested, to: screen)
    }

    private func syncWallpaper(immediate: Bool) throws {
        wallpaperWork?.cancel()
        let resolved = BackgroundResolver.resolve(config.background, isDark: CurtainPainter.resolvedIsDark())
        if case .desktop = resolved {
            try requireRestored(restoreWallpapers())
            return
        }
        if immediate {
            try applyWallpaper(resolved)
            return
        }
        let work = DispatchWorkItem { [weak self] in
            guard let self else {
                return
            }
            do {
                try self.applyWallpaper(resolved)
            } catch {
                self.lastError = describe(error)
            }
        }
        wallpaperWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2, execute: work)
    }

    private func applyWallpaper(_ resolved: ResolvedBackground) throws {
        let screens = NSScreen.screens
        let savedIDs = Set(journal.wallpapers.compactMap { wallpaper in
            WallpaperController.screen(for: wallpaper).flatMap { ScreenMatch.displayID(of: $0) }
        })
        let uncaptured = screens.filter { screen in
            guard let id = ScreenMatch.displayID(of: screen) else { return true }
            return !savedIDs.contains(id)
        }
        let baselines = try uncaptured.map { screen in
            guard let saved = WallpaperController.capture(screen) else {
                throw StageError.wallpaper("Could not read the current wallpaper on \(screen.localizedName).")
            }
            return saved
        }
        if !baselines.isEmpty {
            try saveJournal { $0.wallpapers.append(contentsOf: baselines) }
        }
        try WallpaperController.apply(resolved, to: screens, directory: Support.directory())
    }

    private func syncCurtain() {
        if config.hideIcons {
            curtain.showDesktop(config: config)
        } else {
            curtain.hideDesktop()
        }
    }

    private func syncMenuBar(repack: Bool) throws {
        if config.hideMenuBar {
            curtain.showMenuBar(config: config)
        } else {
            curtain.hideMenuBar()
        }
        onChromeChange?()
        if repack {
            menuWork?.cancel()
            if config.tuckBeforeIcon {
                let work = DispatchWorkItem { [weak self] in
                    guard let self, self.staged else { return }
                    self.coveredMenuItems = MenuBarCensus.items().filter {
                        self.config.hiddenMenuItemIDs.contains($0.id)
                    }
                    self.drawItemCovers()
                }
                menuWork = work
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: work)
            } else {
                try packMenuItems()
            }
        }
        drawItemCovers()
    }

    private func packMenuItems() throws {
        let hidden = Set(config.hiddenMenuItemIDs)
        coveredMenuItems = []
        guard !hidden.isEmpty else { return }

        let groups = Dictionary(grouping: MenuBarCensus.items(), by: \.displayID)
        for items in groups.values {
            let bars = items.map { BarItem(id: $0.id, x: $0.x, width: $0.width) }
            let packed = MenuBarPacker.pack(items: bars, hidden: hidden)
            let targets = Dictionary(uniqueKeysWithValues: packed.map { ($0.id, $0) })
            let attempts = items.compactMap { item -> (MenuBarItem, PackedBarItem)? in
                guard let target = targets[item.id], target.hidden || abs(target.x - item.x) > 0.5 else {
                    return nil
                }
                return (item, target)
            }

            let hiding = attempts.filter { $0.1.hidden }
            try moveMenuItems(hiding)
            let hiddenWindows = Set(hiding.map { $0.0.windowID })
            let remaining = MenuBarCensus.items().filter { hiddenWindows.contains($0.windowID) }
            coveredMenuItems.append(contentsOf: remaining)
            if remaining.isEmpty {
                try moveMenuItems(attempts.filter { !$0.1.hidden })
            }
        }
    }

    private func moveMenuItems(_ attempts: [(MenuBarItem, PackedBarItem)]) throws {
        guard !attempts.isEmpty else { return }
        try saveJournal { journal in
            journal.menuItems.append(contentsOf: attempts.map { item, _ in
                SavedMenuItem(
                    windowID: item.windowID, pid: item.pid, owner: item.owner,
                    x: item.x, y: item.y, width: item.width, height: item.height, moved: true
                )
            })
        }
        var failed: Set<UInt32> = []
        for (item, target) in attempts {
            if !AXWindows.moveToCoreGraphics(pid: item.pid, windowID: item.windowID, x: target.x, y: item.y) {
                failed.insert(item.windowID)
            }
        }
        journal.menuItems.removeAll { failed.contains($0.windowID) }
    }

    private func drawItemCovers() {
        curtain.showItemCovers(coveredMenuItems, config: config)
    }

    private func restoreAll() -> [String] {
        var problems: [String] = []
        problems.append(contentsOf: restoreMenuItems())
        problems.append(contentsOf: restoreWindows())
        problems.append(contentsOf: restoreWallpapers())
        problems.append(contentsOf: restoreDisplays())
        return problems
    }

    private func restoreMenuItems() -> [String] {
        guard !journal.menuItems.isEmpty else { return [] }
        let onScreen = MenuBarCensus.items()
        var problems: [String] = []
        var kept: [SavedMenuItem] = []
        for item in journal.menuItems where item.moved {
            if onScreen.contains(where: {
                $0.pid == item.pid && $0.windowID == item.windowID
                    && abs($0.x - item.x) < 0.5 && abs($0.y - item.y) < 0.5
            }) {
                continue
            }
            guard let app = NSRunningApplication(processIdentifier: item.pid), !app.isTerminated else {
                continue
            }
            let moved = AXWindows.moveToCoreGraphics(pid: item.pid, windowID: item.windowID, x: item.x, y: item.y)
            if !moved {
                kept.append(item)
                problems.append("Could not put \(item.owner) back in the menu bar.")
            }
        }
        journal.menuItems = kept
        return problems
    }

    private func restoreWindows() -> [String] {
        var problems: [String] = []
        var kept: [SavedWindow] = []
        for saved in journal.windows {
            do {
                try WindowArranger.restore(saved)
            } catch StageError.windowMissing {
                continue
            } catch {
                kept.append(saved)
                problems.append(describe(error))
            }
        }
        journal.windows = kept
        return problems
    }

    private func restoreWallpapers() -> [String] {
        var problems: [String] = []
        var kept: [SavedWallpaper] = []
        for saved in journal.wallpapers {
            do {
                try WallpaperController.restore(saved)
            } catch {
                kept.append(saved)
                problems.append(describe(error))
            }
        }
        journal.wallpapers = kept
        return problems
    }

    private func restoreDisplays() -> [String] {
        var problems: [String] = []
        var kept: [SavedDisplay] = []
        for saved in journal.displays {
            do {
                try DisplayController.restore(saved)
            } catch {
                kept.append(saved)
                problems.append(describe(error))
            }
        }
        journal.displays = kept
        return problems
    }

    private func loadJournal() -> Bool {
        do {
            journal = try JournalStore.load() ?? .empty
            journalLoaded = true
            return true
        } catch {
            lastError = "Could not read the stage journal. \(describe(error))"
            return false
        }
    }

    private func saveJournal(_ change: (inout StageJournal) -> Void) throws {
        var next = journal
        change(&next)
        try JournalStore.save(next)
        journal = next
    }

    private func requireRestored(_ problems: [String]) throws {
        if !problems.isEmpty {
            throw StageError.restoration(problems.joined(separator: " "))
        }
    }

    private func finishRestoration() -> [String] {
        var problems = restoreAll()
        coveredMenuItems = []
        do {
            if journalHasBaseline {
                try saveJournal { $0.staged = true }
            } else {
                try JournalStore.clear()
                journal = .empty
            }
        } catch {
            problems.append("Could not update the stage journal. \(describe(error))")
            journal.staged = true
        }
        return problems
    }

    private func recoverIfNeeded() {
        guard journal.staged || journalHasBaseline else { return }
        let problems = finishRestoration()
        lastError = problems.isEmpty ? nil : problems.joined(separator: " ")
    }

    private func refreshWindows() {
        windows = WindowArranger.list()
    }

    private func refreshMenuItems() {
        guard !staged else {
            return
        }
        menuItems = MenuBarCensus.items()
    }

    private func reloadTiles() {
        let large = config.interfaceSize == .large
        tiles = DisplayController.tiles(
            thumbnailMaxWidth: large ? 128 : 96,
            thumbnailMaxHeight: large ? 84 : 64
        )
    }

    private func applyDock() {
        let show = config.showDockIcon || (staged && (config.hideMenuBar || config.tuckBeforeIcon))
        NSApp.setActivationPolicy(show ? .regular : .accessory)
    }

    private func applyLogin() {
        do {
            if config.launchAtLogin {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
        } catch {
            lastError = "Launch at login needs the bundled DeskMop.app. \(error.localizedDescription)"
        }
    }

    private func holdTermination(_ hold: Bool) {
        if hold && !terminationHeld {
            ProcessInfo.processInfo.disableSuddenTermination()
            ProcessInfo.processInfo.disableAutomaticTermination(terminationReason)
            terminationHeld = true
        } else if !hold && terminationHeld {
            ProcessInfo.processInfo.enableAutomaticTermination(terminationReason)
            ProcessInfo.processInfo.enableSuddenTermination()
            terminationHeld = false
        }
    }

    private func observeSystem() {
        NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.screensChanged() }
        }
        DistributedNotificationCenter.default().addObserver(
            forName: Notification.Name("AppleInterfaceThemeChangedNotification"),
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.appearanceChanged() }
        }
    }

    private func screensChanged() {
        reloadTiles()
        guard staged, !applying else {
            return
        }
        syncCurtain()
        if config.hideMenuBar {
            curtain.showMenuBar(config: config)
        }
    }

    private func appearanceChanged() {
        guard staged, !applying else {
            return
        }
        do {
            try syncWallpaper(immediate: true)
        } catch {
            stageLog.error("appearance wallpaper sync failed: \(describe(error), privacy: .public)")
            lastError = describe(error)
        }
        syncCurtain()
        if config.hideMenuBar {
            curtain.showMenuBar(config: config)
        }
        drawItemCovers()
    }

    private func isColor(_ background: StageBackground) -> Bool {
        if case .color = background {
            return true
        }
        return false
    }
}
