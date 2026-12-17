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
    private var hasStoredOpenCodeGoKey = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        hasStoredOpenCodeGoKey = OpenCodeGoKeychain.read() != nil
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
            onConfigureOpenCodeGoKey: { [weak self] in
                self?.configureOpenCodeGoKey()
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

    private func configureOpenCodeGoKey() {
        NSApp.activate(ignoringOtherApps: true)
        let hasStoredKey = OpenCodeGoKeychain.read() != nil
        hasStoredOpenCodeGoKey = hasStoredKey
        let alert = NSAlert()
        alert.messageText = "OpenCode Go API Key"
        alert.informativeText = hasStoredKey
            ? "Enter a new OpenCode Go API key to replace the key stored in Keychain, or remove it."
            : "Enter your OpenCode Go API key. It will be stored in macOS Keychain."
        let input = KeyEntryField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
        input.placeholderString = "sk-…"
        alert.accessoryView = input
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")
        if hasStoredKey {
            alert.addButton(withTitle: "Remove")
        }
        alert.window.initialFirstResponder = input
        let response = alert.runModal()
        switch response {
        case .alertFirstButtonReturn:
            let key = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !key.isEmpty else {
                showKeychainError("Enter an OpenCode Go API key.")
                return
            }
            if OpenCodeGoKeychain.save(key) {
                hasStoredOpenCodeGoKey = true
                render()
                model.refresh()
            } else {
                showKeychainError("Could not save the OpenCode Go API key to macOS Keychain.")
            }
        case .alertThirdButtonReturn where hasStoredKey:
            if OpenCodeGoKeychain.delete() {
                hasStoredOpenCodeGoKey = false
                render()
                model.refresh()
            } else {
                showKeychainError("Could not remove the OpenCode Go API key from macOS Keychain.")
            }
        default:
            break
        }
    }

    private func showKeychainError(_ message: String) {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "OpenCode Go API Key"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.runModal()
    }

    private func render() {
        guard let menu else { return }
        let keyTitle = hasStoredOpenCodeGoKey
            ? "OpenCode Go API Key…"
            : "Set OpenCode Go API Key…"
        menu.render(
            meters: model.poolSelection.meters,
            refreshing: model.refreshing,
            entries: menuEntries(
                presentation: model.presentation,
                refreshing: model.refreshing,
                scheduleNote: model.scheduleNote,
                refreshSelection: model.refreshSelection,
                refreshOnOpen: model.refreshOnOpen,
                poolSubmenu: model.poolSelection.submenu,
                openCodeGoKeyEntry: .button(title: keyTitle, action: .configureOpenCodeGoKey, enabled: true)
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
    private var peakTimer: Timer?
    private var started = false
    private var lastCheck: Date?
    private var refreshRequested = false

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
        armPeakTimer()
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

    private func armPeakTimer() {
        peakTimer?.invalidate()
        peakTimer = nil
        guard started else { return }
        let next = nextOpenCodeGoPeakTransition(after: Date())
        let timer = Timer(fire: next, interval: 0, repeats: false) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.onChange?()
                self.armPeakTimer()
            }
        }
        timer.tolerance = 5
        RunLoop.main.add(timer, forMode: .common)
        peakTimer = timer
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        peakTimer?.invalidate()
        peakTimer = nil
        runner.stop()
    }

    func refresh() {
        guard !refreshing else {
            refreshRequested = true
            return
        }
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
                    if self.refreshRequested {
                        self.refreshRequested = false
                        self.refresh()
                    }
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
    private let onConfigureOpenCodeGoKey: () -> Void
    private let onMenuUpdate: () -> Void
    private let onMenuOpen: () -> Void

    init(
        onRefresh: @escaping () -> Void,
        onQuit: @escaping () -> Void,
        onRefreshSchedule: @escaping (RefreshSchedule) -> Void,
        onToggleRefreshOnOpen: @escaping () -> Void,
        onTogglePool: @escaping (QuotaPoolID) -> Void,
        onConfigureOpenCodeGoKey: @escaping () -> Void,
        onMenuUpdate: @escaping () -> Void,
        onMenuOpen: @escaping () -> Void
    ) {
        self.onRefresh = onRefresh
        self.onQuit = onQuit
        self.onRefreshSchedule = onRefreshSchedule
        self.onToggleRefreshOnOpen = onToggleRefreshOnOpen
        self.onTogglePool = onTogglePool
        self.onConfigureOpenCodeGoKey = onConfigureOpenCodeGoKey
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

    func render(meters: [QuotaMeter], refreshing: Bool, entries: [QuotaMenuEntry], now: Date = Date()) {
        if let button = statusItem.button {
            button.image = quotaMeterIcon(meters, now: now)
            let summary = meters.map { $0.summary(at: now) }.joined(separator: "\n")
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

    @objc func configureOpenCodeGoKeyMenuItem() {
        onConfigureOpenCodeGoKey()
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
        case .configureOpenCodeGoKey:
            return #selector(configureOpenCodeGoKeyMenuItem)
        }
    }

    private func keyEquivalent(for action: QuotaMenuAction) -> String {
        switch action {
        case .refresh:
            return "r"
        case .quit:
            return "q"
        case .setRefreshSchedule, .toggleRefreshOnOpen, .toggleMenuBarPool, .configureOpenCodeGoKey:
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

// Accessory apps have no Edit menu, so forward standard editing key
// equivalents to the field editor in modal key prompts.
@MainActor
private final class KeyEntryField: NSSecureTextField {
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard event.type == .keyDown else {
            return super.performKeyEquivalent(with: event)
        }
        let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
        guard let chars = event.charactersIgnoringModifiers?.lowercased() else {
            return super.performKeyEquivalent(with: event)
        }
        if flags == .command {
            switch chars {
            case "v":
                return NSApp.sendAction(#selector(NSText.paste(_:)), to: nil, from: self)
            case "a":
                return NSApp.sendAction(#selector(NSText.selectAll(_:)), to: nil, from: self)
            case "z":
                return NSApp.sendAction(Selector(("undo:")), to: nil, from: self)
            default:
                break
            }
        } else if flags == [.command, .shift], chars == "z" {
            return NSApp.sendAction(Selector(("redo:")), to: nil, from: self)
        }
        return super.performKeyEquivalent(with: event)
    }
}
