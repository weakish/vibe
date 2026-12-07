import AppKit
import MenubarXCore

final class TabController: NSObject, NSWindowDelegate {
    let id: UUID
    weak var app: AppDelegate?
    let browser: BrowserController
    private(set) var statusItem: NSStatusItem?
    private var panel: NSPanel?
    private var detachedWindow: NSWindow?
    private var refreshTimer: Timer?
    private var refreshInterval: Int?
    private var favicon: NSImage?
    private let favicons = FaviconLoader()

    init(id: UUID) {
        self.id = id
        browser = BrowserController(tabID: id)
        super.init()
    }

    func connect(_ app: AppDelegate) {
        self.app = app
        browser.app = app
    }

    var isVisible: Bool {
        panel?.isVisible == true || detachedWindow?.isVisible == true
    }

    func owns(_ window: NSWindow) -> Bool {
        window === panel || window === detachedWindow
    }

    func hit(_ point: NSPoint) -> Bool {
        if let frame = windowFrame, frame.insetBy(dx: -2, dy: -2).contains(point) { return true }
        if let frame = statusFrame, frame.insetBy(dx: -4, dy: -4).contains(point) { return true }
        return false
    }

    func installStatusItem() {
        // Leave autosaveName unset. Restoring a parked frame is how a menu
        // bar manager's off-screen position sticks after the manager quits.
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.target = self
        item.button?.action = #selector(statusClicked(_:))
        item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
        statusItem = item
        applyIcon()
    }

    func removeStatusItem() {
        if let statusItem {
            NSStatusBar.system.removeStatusItem(statusItem)
        }
        statusItem = nil
    }

    func teardown() {
        refreshTimer?.invalidate()
        browser.unload()
        panel?.orderOut(nil)
        detachedWindow?.orderOut(nil)
        removeStatusItem()
    }

    func sync() {
        guard let app, let tab = app.state.tab(id) else { return }
        let bookmarked = tab.isLauncher ? false : app.state.isBookmarked(tab.address)
        let loadPage = isVisible || tab.pinned || tab.detached || !app.state.settings.unloadWhenHidden
        browser.render(tab, bookmarks: app.state.bookmarks, bookmarked: bookmarked, loadPage: loadPage)
        applyIcon()
        updateWindowChrome(tab)
        updateRefreshTimer(seconds: tab.refreshSeconds)
        if tab.detached {
            ensureDetached(tab)
        } else {
            detachedWindow?.orderOut(nil)
        }
    }

    func toggle() {
        guard let tab = app?.state.tab(id) else { return }
        if tab.detached {
            guard let window = detachedWindow else {
                showDetached()
                return
            }
            if window.isVisible {
                window.orderOut(nil)
                app?.returnFocusIfIdle()
            } else {
                showDetached()
            }
            return
        }
        if panel?.isVisible == true {
            hide()
        } else {
            showPanel()
        }
    }

    func show() {
        if app?.state.tab(id)?.detached == true {
            showDetached()
        } else {
            showPanel()
        }
    }

    func hide() {
        panel?.orderOut(nil)
        if app?.state.tab(id)?.detached == true {
            detachedWindow?.orderOut(nil)
        }
        if app?.state.settings.unloadWhenHidden == true, app?.state.tab(id)?.pinned != true, app?.state.tab(id)?.detached != true {
            browser.unload()
        }
        app?.returnFocusIfIdle()
    }

    func focusAddress() {
        show()
        browser.focusAddress()
    }

    func applyFavicon(page: URL, hint: String?, session: URLSession) {
        favicons.load(page: page, hint: hint, session: session) { [weak self] image in
            guard let self else { return }
            self.favicon = image
            self.applyIcon()
        }
    }

    func popUpMenu(in view: NSView) {
        guard let menu = app?.menu(for: id) else { return }
        let point = NSPoint(x: 0, y: view.isFlipped ? view.bounds.height : 0)
        menu.popUp(positioning: nil, at: point, in: view)
    }

    func windowDidEndLiveResize(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        let detached = window === detachedWindow
        let frame = detached ? window.contentRect(forFrameRect: window.frame) : window.frame
        app?.noteResize(id: id, width: frame.width, height: frame.height)
        if detached {
            app?.noteDetachedFrame(id: id, frame: window.frame)
        }
    }

    func windowDidMove(_ notification: Notification) {
        guard let window = notification.object as? NSWindow, window === detachedWindow else { return }
        app?.noteDetachedFrame(id: id, frame: window.frame)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if sender === detachedWindow {
            app?.setDetached(id, false)
            sender.orderOut(nil)
            return false
        }
        hide()
        return false
    }

    private func showPanel() {
        guard let app, let tab = app.state.tab(id) else { return }
        app.clearBadge(id)
        let window = ensurePanel(tab)
        place(window)
        window.level = .floating
        moveBrowser(to: window)
        app.activateForBrowser()
        detachedWindow?.orderOut(nil)
        window.makeKeyAndOrderFront(nil)
        app.lastShown = id
        sync()
    }

    func applySize() {
        guard let tab = app?.state.tab(id) else { return }
        if panel?.isVisible == true, let panel {
            place(panel)
        }
        if detachedWindow?.isVisible == true, let window = detachedWindow, tab.size.preset != .custom {
            var frame = window.frame
            let dims = tab.size.dimensions()
            let contentRect = NSRect(x: 0, y: 0, width: dims.width, height: dims.height)
            frame.size = window.frameRect(forContentRect: contentRect).size
            window.setFrame(frame, display: true)
            app?.noteDetachedFrame(id: id, frame: window.frame)
        }
    }

    private func showDetached() {
        guard let app, let tab = app.state.tab(id) else { return }
        app.clearBadge(id)
        let window = ensureDetached(tab)
        panel?.orderOut(nil)
        moveBrowser(to: window)
        app.activateForBrowser()
        window.makeKeyAndOrderFront(nil)
        app.lastShown = id
        sync()
    }

    private func ensurePanel(_ tab: Tab) -> NSPanel {
        if let panel { return panel }
        let size = tab.size.dimensions()
        let window = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: size.width, height: size.height),
            styleMask: [.titled, .closable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isFloatingPanel = true
        window.level = .floating
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.isMovable = false
        window.isReleasedWhenClosed = false
        window.hidesOnDeactivate = false
        window.delegate = self
        window.standardWindowButton(.closeButton)?.isHidden = true
        window.standardWindowButton(.miniaturizeButton)?.isHidden = true
        window.standardWindowButton(.zoomButton)?.isHidden = true
        panel = window
        return window
    }

    private func ensureDetached(_ tab: Tab) -> NSWindow {
        if let detachedWindow { return detachedWindow }
        let size = tab.size.dimensions()
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: size.width, height: size.height),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = tab.title
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.level = tab.pinned ? .floating : .normal
        if let frame = tab.detachedFrame {
            window.setFrame(NSRect(x: frame.x, y: frame.y, width: frame.width, height: frame.height), display: false)
        } else {
            window.center()
        }
        window.delegate = self
        detachedWindow = window
        return window
    }

    private func place(_ window: NSWindow) {
        guard let app, let tab = app.state.tab(id) else { return }
        let button = statusFrame ?? NSRect(x: 400, y: 800, width: 24, height: 24)
        let mouse = NSEvent.mouseLocation
        let pointer = Box(x: mouse.x, y: mouse.y, width: 1, height: 1)
        let screens = NSScreen.screens.map { box($0.frame) }
        let anchor = panelAnchor(
            button: box(button),
            pointer: pointer,
            screens: screens,
            bartenderCompatibility: app.state.settings.bartenderCompatibility
        )
        let screen = screenContaining(anchor) ?? statusItem?.button?.window?.screen ?? NSScreen.main
        let visible = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
        let ideal = tab.size.dimensions()
        let placed = placedPanel(button: anchor, size: ideal, visible: box(visible))
        window.setFrame(nsRect(placed), display: true)
    }

    private func screenContaining(_ anchor: Box) -> NSScreen? {
        let px = anchor.x + anchor.width / 2
        let py = anchor.y + anchor.height / 2
        return NSScreen.screens.first { screen in
            let frame = screen.frame
            return px >= frame.minX && px < frame.maxX && py >= frame.minY && py < frame.maxY
        }
    }

    private func moveBrowser(to window: NSWindow) {
        if panel?.contentViewController === browser { panel?.contentViewController = nil }
        if detachedWindow?.contentViewController === browser { detachedWindow?.contentViewController = nil }
        window.contentViewController = browser
    }

    private func updateWindowChrome(_ tab: Tab) {
        panel?.level = .floating
        detachedWindow?.level = tab.pinned ? .floating : .normal
        detachedWindow?.title = tab.title
    }

    private func updateRefreshTimer(seconds: Int?) {
        let normalized = seconds.flatMap { $0 > 0 ? $0 : nil }
        guard normalized != refreshInterval else { return }
        refreshInterval = normalized
        refreshTimer?.invalidate()
        refreshTimer = nil
        guard let normalized else { return }
        refreshTimer = Timer.scheduledTimer(withTimeInterval: TimeInterval(normalized), repeats: true) { [weak self] _ in
            self?.browser.reload(fromOrigin: false)
        }
    }

    func pointerIsOverIcon(_ point: NSPoint) -> Bool {
        guard let frame = statusFrame else { return false }
        return frame.insetBy(dx: -4, dy: -4).contains(point)
    }

    func prepareForNewPage() {
        cancelFaviconRequest()
        favicon = nil
        applyIcon()
    }

    func cancelFaviconRequest() {
        favicons.cancel()
    }

    private func applyIcon() {
        guard let button = statusItem?.button, var tab = app?.state.tab(id) else { return }
        if app?.state.settings.showBadge != true {
            tab.hasUnseenChange = false
        }
        button.image = statusBarImage(for: tab, favicon: favicon)
        button.imageScaling = .scaleProportionallyDown
        let label = tab.isLauncher ? "MenubarX" : tab.title
        button.toolTip = label
        button.setAccessibilityIdentifier("menubarx-\(id.uuidString)")
        button.setAccessibilityLabel(label)
    }

    private var statusFrame: NSRect? {
        guard let button = statusItem?.button, let window = button.window else { return nil }
        return window.convertToScreen(button.convert(button.bounds, to: nil))
    }

    private var windowFrame: NSRect? {
        if panel?.isVisible == true { return panel?.frame }
        if detachedWindow?.isVisible == true { return detachedWindow?.frame }
        return nil
    }

    @objc private func statusClicked(_ sender: Any?) {
        let event = NSApp.currentEvent
        let right = event?.type == .rightMouseUp || event?.modifierFlags.contains(.control) == true
        if right {
            guard let button = statusItem?.button, let menu = app?.menu(for: id) else { return }
            menu.popUp(positioning: nil, at: NSPoint(x: 0, y: 0), in: button)
            return
        }
        toggle()
    }
}
