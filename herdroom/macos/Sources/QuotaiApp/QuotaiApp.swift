import AppKit
import QuotaiCore

@main
@MainActor
enum QuotaiMain {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let delegate = QuotaiDelegate()
        app.delegate = delegate
        withExtendedLifetime(delegate) {
            app.run()
        }
    }
}

@MainActor
final class QuotaiDelegate: NSObject, NSApplicationDelegate {
    private let model = QuotaModel()
    private var menu: StatusMenuController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = StatusMenuController(
            onRefresh: { [weak self] in self?.model.refresh() },
            onQuit: { NSApp.terminate(nil) },
            onRefreshSchedule: { [weak self] schedule in
                self?.model.setRefreshSchedule(schedule)
            },
            onToggleRefreshOnOpen: { [weak self] in
                self?.model.toggleRefreshOnOpen()
            },
            onTogglePool: { [weak self] id in
                self?.model.togglePool(id)
            },
            onMenuUpdate: { [weak self] in
                self?.render()
            },
            onMenuOpen: { [weak self] in
                self?.model.refreshOnMenuOpen()
            }
        )
        self.menu = menu
        model.onChange = { [weak self] in
            self?.render()
        }
        render()
        model.start()
    }

    func applicationWillTerminate(_ notification: Notification) {
        model.stop()
    }

    private func render() {
        guard let menu else { return }
        menu.render(
            meters: model.poolSelection.meters,
            refreshing: model.refreshing,
            entries: menuEntries(
                presentation: model.presentation,
                refreshing: model.refreshing,
                scheduleNote: model.scheduleNote,
                refreshSelection: model.refreshSelection,
                refreshOnOpen: model.refreshOnOpen,
                poolSubmenu: model.poolSelection.submenu
            )
        )
    }
}

@MainActor
final class QuotaModel {
    private(set) var presentation = QuotaPresentation.idle
    private(set) var refreshing = false
    private(set) var scheduleState: RefreshScheduleState
    private(set) var refreshOnOpen: Bool
    private(set) var poolSelection: MenuBarPoolSelection
    var onChange: (() -> Void)?

    private let runner = QuotaRunner()
    private let defaults: UserDefaults
    private var timer: Timer?
    private var started = false
    private var lastCheck: Date?

    var scheduleNote: String? { scheduleState.note }
    var refreshSelection: RefreshSchedule? { scheduleState.selection }

    init(
        defaults: UserDefaults = .standard,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) {
        self.defaults = defaults
        scheduleState = refreshScheduleState(environment: environment, defaults: defaults)
        refreshOnOpen = storedRefreshOnOpen(defaults: defaults)
        poolSelection = MenuBarPoolSelection(defaults: defaults)
    }

    func togglePool(_ id: QuotaPoolID) {
        poolSelection.toggle(id, defaults: defaults)
        onChange?()
    }

    func setRefreshSchedule(_ schedule: RefreshSchedule) {
        scheduleState = applyingRefreshSchedule(schedule, defaults: defaults)
        if started {
            armTimer()
        }
        onChange?()
    }

    func toggleRefreshOnOpen() {
        refreshOnOpen.toggle()
        saveRefreshOnOpen(refreshOnOpen, defaults: defaults)
        onChange?()
    }

    func refreshOnMenuOpen() {
        if shouldRefreshOnOpen(enabled: refreshOnOpen, lastCheck: lastCheck, now: Date()) {
            refresh()
        }
    }

    func start() {
        if started {
            return
        }
        started = true
        armTimer()
        refresh()
    }

    private func armTimer() {
        timer?.invalidate()
        timer = nil
        guard let interval = scheduleState.interval else { return }
        let timer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refresh() }
        }
        timer.tolerance = min(30.0, interval / 10)
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        runner.stop()
    }

    func refresh() {
        guard !refreshing else { return }
        refreshing = true
        onChange?()
        let previous = presentation
        let runner = self.runner
        DispatchQueue.global(qos: .utility).async {
            let output = runner.fetch()
            // Apply results even while AppKit is tracking the open menu.
            RunLoop.main.perform(inModes: [.default, .eventTracking]) {
                MainActor.assumeIsolated {
                    let now = Date()
                    self.presentation = presentationAfterQuotaRun(
                        previous: previous,
                        stdout: output.stdout,
                        stderr: output.stderr,
                        exitCode: output.exitCode,
                        failure: output.failure,
                        installedAgents: output.installedAgents,
                        now: now
                    )
                    self.poolSelection.update(
                        meters: self.presentation.meters,
                        installedAgents: output.installedAgents
                    )
                    self.lastCheck = now
                    self.refreshing = false
                    self.onChange?()
                }
            }
        }
    }
}

@MainActor
final class StatusMenuController: NSObject, NSMenuDelegate {
    private let statusItem = NSStatusBar.system.statusItem(withLength: 30)
    private let menu = NSMenu()
    private var renderedEntries: [QuotaMenuEntry] = []
    private lazy var refreshItem: NSMenuItem = {
        let action = selector(for: .refresh)
        let key = keyEquivalent(for: .refresh)
        let item = NSMenuItem(title: "Refresh", action: action, keyEquivalent: key)
        item.target = self
        item.keyEquivalentModifierMask = .command
        item.view = RefreshMenuRow(target: self, action: action, shortcut: "⌘\(key.uppercased())")
        return item
    }()
    private let onRefresh: () -> Void
    private let onQuit: () -> Void
    private let onRefreshSchedule: (RefreshSchedule) -> Void
    private let onToggleRefreshOnOpen: () -> Void
    private let onTogglePool: (QuotaPoolID) -> Void
    private let onMenuUpdate: () -> Void
    private let onMenuOpen: () -> Void

    init(
        onRefresh: @escaping () -> Void,
        onQuit: @escaping () -> Void,
        onRefreshSchedule: @escaping (RefreshSchedule) -> Void,
        onToggleRefreshOnOpen: @escaping () -> Void,
        onTogglePool: @escaping (QuotaPoolID) -> Void,
        onMenuUpdate: @escaping () -> Void,
        onMenuOpen: @escaping () -> Void
    ) {
        self.onRefresh = onRefresh
        self.onQuit = onQuit
        self.onRefreshSchedule = onRefreshSchedule
        self.onToggleRefreshOnOpen = onToggleRefreshOnOpen
        self.onTogglePool = onTogglePool
        self.onMenuUpdate = onMenuUpdate
        self.onMenuOpen = onMenuOpen
        super.init()
        menu.autoenablesItems = false
        menu.delegate = self
        statusItem.menu = menu
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        onMenuUpdate()
    }

    func menuWillOpen(_ menu: NSMenu) {
        RunLoop.main.perform(inModes: [.default, .eventTracking]) { [weak self] in
            MainActor.assumeIsolated {
                self?.onMenuOpen()
            }
        }
    }

    func menu(_ menu: NSMenu, willHighlight item: NSMenuItem?) {
        (refreshItem.view as? RefreshMenuRow)?.highlighted = item === refreshItem
    }

    func render(meters: [QuotaMeter], refreshing: Bool, entries: [QuotaMenuEntry]) {
        if let button = statusItem.button {
            button.image = quotaMeterIcon(meters)
            let summary = meters.map(\.summary).joined(separator: "\n")
            let status = refreshing ? "Herdroom, refreshing" : "Herdroom"
            let description = summary.isEmpty ? status : "\(status)\n\(summary)"
            button.toolTip = description
            button.setAccessibilityLabel(description)
        }
        refreshItem.isEnabled = !refreshing
        (refreshItem.view as? RefreshMenuRow)?.refreshing = refreshing

        // Keep the embedded Refresh button attached while its action and the
        // resulting quota update run inside the menu's tracking session.
        let changes = entries.difference(from: renderedEntries) { first, second in
            if case .button(_, .refresh, _) = first, case .button(_, .refresh, _) = second {
                return true
            }
            return first == second
        }
        for change in changes {
            switch change {
            case let .remove(offset, _, _):
                menu.removeItem(at: offset)
            case let .insert(offset, entry, _):
                menu.insertItem(menuItem(for: entry), at: offset)
            }
        }
        renderedEntries = entries
    }

    @objc func refreshMenuItem() {
        guard refreshItem.isEnabled else { return }
        onRefresh()
    }

    @objc func quitMenuItem(_ sender: NSMenuItem) {
        onQuit()
    }

    @objc func toggleRefreshOnOpenMenuItem() {
        onToggleRefreshOnOpen()
    }

    @objc func refreshScheduleMenuItem(_ sender: NSMenuItem) {
        guard let token = sender.representedObject as? String,
              let schedule = refreshSchedule(token: token) else {
            return
        }
        onRefreshSchedule(schedule)
    }

    @objc func togglePoolMenuItem(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? QuotaPoolID else { return }
        onTogglePool(id)
    }

    private func menuItem(for entry: QuotaMenuEntry) -> NSMenuItem {
        switch entry {
        case let .label(text):
            return quotaLabelMenuItem(text)
        case .button(_, .refresh, _):
            return refreshItem
        case let .button(title, action, enabled):
            let item = NSMenuItem(
                title: title,
                action: selector(for: action),
                keyEquivalent: keyEquivalent(for: action)
            )
            item.target = self
            item.isEnabled = enabled
            return item
        case let .option(title, action, checked, enabled):
            let item = NSMenuItem(title: title, action: selector(for: action), keyEquivalent: "")
            item.target = self
            item.state = checked ? .on : .off
            item.isEnabled = enabled
            if case let .setRefreshSchedule(schedule) = action,
               let token = refreshScheduleToken(schedule) {
                item.representedObject = token
            }
            if case let .toggleMenuBarPool(id) = action {
                item.representedObject = id
            }
            return item
        case let .submenu(title, entries):
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            let submenu = NSMenu()
            submenu.autoenablesItems = false
            for child in entries {
                submenu.addItem(menuItem(for: child))
            }
            item.submenu = submenu
            return item
        case .separator:
            return .separator()
        }
    }

    private func selector(for action: QuotaMenuAction) -> Selector {
        switch action {
        case .refresh:
            return #selector(refreshMenuItem)
        case .quit:
            return #selector(quitMenuItem(_:))
        case .setRefreshSchedule:
            return #selector(refreshScheduleMenuItem(_:))
        case .toggleRefreshOnOpen:
            return #selector(toggleRefreshOnOpenMenuItem)
        case .toggleMenuBarPool:
            return #selector(togglePoolMenuItem(_:))
        }
    }

    private func keyEquivalent(for action: QuotaMenuAction) -> String {
        switch action {
        case .refresh:
            return "r"
        case .quit:
            return "q"
        case .setRefreshSchedule, .toggleRefreshOnOpen, .toggleMenuBarPool:
            return ""
        }
    }
}

@MainActor
private final class RefreshMenuRow: NSView {
    private let button: NSButton
    private let shortcut: NSTextField

    var refreshing = false {
        didSet {
            button.isEnabled = !refreshing
            updateText()
        }
    }

    var highlighted = false {
        didSet { updateText() }
    }

    init(target: AnyObject, action: Selector, shortcut: String) {
        self.button = NSButton(title: "Refreshing…", target: target, action: action)
        self.shortcut = NSTextField(labelWithString: shortcut)
        button.isBordered = false
        button.alignment = .left
        button.font = .menuFont(ofSize: 0)
        button.sizeToFit()
        self.shortcut.font = button.font
        self.shortcut.sizeToFit()
        self.shortcut.setAccessibilityElement(false)

        let padding: CGFloat = 14
        let height = max(button.frame.height, self.shortcut.frame.height) + 6
        let width = button.frame.width + self.shortcut.frame.width + 3 * padding
        super.init(frame: NSRect(x: 0, y: 0, width: width, height: height))
        autoresizingMask = .width

        self.shortcut.frame.origin = NSPoint(x: width - padding - self.shortcut.frame.width,
                                             y: (height - self.shortcut.frame.height) / 2)
        self.shortcut.autoresizingMask = .minXMargin
        button.frame = NSRect(x: padding, y: 0, width: width - 2 * padding, height: height)
        button.autoresizingMask = .width
        addSubview(self.shortcut)
        addSubview(button)
        updateText()
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        guard highlighted && !refreshing else { return }
        NSColor.selectedContentBackgroundColor.setFill()
        NSBezierPath(roundedRect: bounds.insetBy(dx: 3, dy: 1), xRadius: 4, yRadius: 4).fill()
    }

    private func updateText() {
        let color: NSColor
        if refreshing {
            color = .disabledControlTextColor
        } else {
            color = highlighted ? .selectedMenuItemTextColor : .labelColor
        }
        button.attributedTitle = NSAttributedString(
            string: refreshing ? "Refreshing…" : "Refresh",
            attributes: [.font: NSFont.menuFont(ofSize: 0), .foregroundColor: color]
        )
        shortcut.textColor = color
        needsDisplay = true
    }
}

@MainActor
private func quotaLabelMenuItem(_ text: String) -> NSMenuItem {
    let label = NSTextField(labelWithString: text)
    label.font = .menuFont(ofSize: 0)
    label.textColor = .labelColor
    label.sizeToFit()

    let item = NSMenuItem(title: text, action: nil, keyEquivalent: "")
    item.isEnabled = false
    item.view = paddedMenuRow(label)
    return item
}

@MainActor
private func paddedMenuRow(_ content: NSView) -> NSView {
    let horizontalPadding: CGFloat = 14
    let verticalPadding: CGFloat = 3
    content.frame.origin = NSPoint(x: horizontalPadding, y: verticalPadding)
    let size = NSSize(
        width: content.frame.width + 2 * horizontalPadding,
        height: content.frame.height + 2 * verticalPadding
    )
    let row = NSView(frame: NSRect(origin: .zero, size: size))
    row.addSubview(content)
    return row
}
