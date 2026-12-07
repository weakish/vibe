import AppKit
import MenubarXCore
import UserNotifications
import WebKit

@MainActor
final class WebEnvironment {
    let store: WKWebsiteDataStore
    private var iconSession: URLSession?
    var ruleList: WKContentRuleList?
    var adBlockError: String?

    var faviconSession: URLSession {
        if let iconSession { return iconSession }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.proxyConfigurations = store.proxyConfigurations
        let session = URLSession(configuration: configuration)
        iconSession = session
        return session
    }

    init(settings: Settings) {
        store = WKWebsiteDataStore(forIdentifier: settings.dataStoreID)
        applyProxy(settings.proxy)
    }

    func applyProxy(_ settings: ProxySettings) {
        store.proxyConfigurations = proxyConfigurations(for: settings)
        iconSession?.invalidateAndCancel()
        iconSession = nil
    }
}

final class MenuToken: NSObject {
    let id: UUID
    let value: String
    init(_ id: UUID, _ value: String = "") {
        self.id = id
        self.value = value
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private(set) var state = AppState.fresh()
    private(set) var web: WebEnvironment!
    var lastShown: UUID?
    private var storeURL: URL?
    private var tabs: [UUID: TabController] = [:]
    private var previousApp: NSRunningApplication?
    private var saveTimer: Timer?
    private var hoverTimer: Timer?
    private var hoverID: UUID?
    private var hoverSince: Date?
    private var hotKey: HotKey?
    private var settingsWindow: SettingsWindow?
    private var scriptWindow: ScriptEditor?
    private var downloads: [URL] = []
    private var monitors: [Any] = []
    private var notificationPermissionReplies: [String: [(String) -> Void]] = [:]

    private var controllers: [TabController] {
        state.tabs.compactMap { tabs[$0.id] }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if Bundle.main.bundleIdentifier != nil {
            UNUserNotificationCenter.current().delegate = self
        }
        installMainMenu()
        do {
            let url = try StateStore.applicationSupportURL()
            let lockURL = url.deletingLastPathComponent().appendingPathComponent(".lock")
            guard try InstanceLock.acquire(url: lockURL) else {
                try FileHandle.standardError.write(contentsOf: Data("MenubarX is already running.\n".utf8))
                NSApp.terminate(nil)
                return
            }
            try loadState(from: url)
            storeURL = url
        } catch {
            alert(title: "Could not start MenubarX", message: error.localizedDescription)
            NSApp.terminate(nil)
            return
        }
        web = WebEnvironment(settings: state.settings)
        applyAppearance()
        if state.settings.launchAtLogin {
            try? LoginItem.setEnabled(true)
        }
        for tab in state.tabs {
            mount(tab)
        }
        compileAdBlock()
        installMonitors()
        hotKey = HotKey.optionX { [weak self] in self?.toggleLast() }
        updateHoverTimer()
        for tab in state.tabs where tab.detached {
            tabs[tab.id]?.show()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        saveNow()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func submit(id: UUID, raw: String) {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let wasLauncher = state.tab(id)?.isLauncher ?? true
        switch destination(for: raw, engine: state.settings.searchEngine, home: home) {
        case .launcher:
            state.updateTab(id) { tab in
                tab.address = ""
                tab.title = "MenubarX"
                tab.iconText = "sf:globe"
                tab.hasUnseenChange = false
            }
        case .url(let url), .search(let url):
            state.updateTab(id) { tab in
                tab.address = url.absoluteString
                if wasLauncher {
                    tab.title = url.host ?? url.absoluteString
                }
                if tab.iconText == "sf:globe" {
                    tab.iconText = nil
                }
                if wasLauncher && state.settings.hideAddressBarAfterNavigation {
                    tab.showsAddressBar = false
                }
            }
        }
        tabs[id]?.prepareForNewPage()
        tabs[id]?.sync()
        scheduleSave()
    }

    func committed(id: UUID, url: URL) {
        let previousAddress = state.tab(id)?.address
        if url.host != URL(string: previousAddress ?? "")?.host {
            tabs[id]?.prepareForNewPage()
        } else if previousAddress != url.absoluteString {
            tabs[id]?.cancelFaviconRequest()
        }
        state.updateTab(id) { tab in
            if tab.address != url.absoluteString {
                tab.address = url.absoluteString
                if tab.iconText == "sf:globe" {
                    tab.iconText = nil
                }
            }
        }
        tabs[id]?.sync()
        scheduleSave()
    }

    func retitle(id: UUID, title: String) {
        let showBadge = state.settings.showBadge && tabs[id]?.isVisible == false
        state.updateTab(id) { tab in
            tab.title = title
            if showBadge {
                tab.hasUnseenChange = true
            }
        }
        tabs[id]?.sync()
        scheduleSave()
    }

    func faviconHint(id: UUID, page: URL, hint: String?) {
        guard let tab = state.tab(id), tab.iconText == nil, URL(string: tab.address) == page else { return }
        tabs[id]?.applyFavicon(page: page, hint: hint, session: web.faviconSession)
    }

    func clearBadge(id: UUID) {
        state.updateTab(id) { $0.hasUnseenChange = false }
    }

    func handleNotification(
        tabID: UUID,
        fields: [String: String],
        origin: String?,
        reply: @escaping ([String: Any]) -> Void
    ) {
        guard let command = parseWebNotificationCommand(fields) else {
            reply(["ok": false])
            return
        }
        switch command {
        case .request:
            resolveNotificationPermission(origin: origin) { permission in
                reply(["permission": permission])
            }
        case .show(let title, let body, let tag, let note):
            let permission = storedNotificationPermission(state.notificationPermissions, origin: origin)
            let delivery = webNotificationDelivery(
                origin: origin,
                permission: permission,
                title: title,
                body: body,
                tag: tag,
                note: note
            )
            guard let origin, case .deliver(let shownTitle, let shownBody, let shownTag, let shownNote) = delivery else {
                reply(["ok": false])
                return
            }
            let identifier = notificationIdentifier(origin: origin, tag: shownTag)
            postPageNotification(
                identifier: identifier,
                title: shownTitle,
                body: shownBody,
                tab: tabID,
                origin: origin,
                note: shownNote
            ) { [weak self] posted in
                if posted {
                    self?.noteNotificationPosted(tabID: tabID)
                }
                reply(["ok": posted])
            }
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else {
            completionHandler()
            return
        }
        let info = response.notification.request.content.userInfo
        let tab = info["tab"] as? String ?? ""
        let origin = info["origin"] as? String ?? ""
        let note = info["note"] as? String ?? ""
        DispatchQueue.main.async { [weak self] in
            self?.openNotification(tab: tab, note: note, origin: origin)
            completionHandler()
        }
    }

    private func resolveNotificationPermission(origin: String?, reply: @escaping (String) -> Void) {
        let current = storedNotificationPermission(state.notificationPermissions, origin: origin)
        guard let origin, current == .default else {
            reply(current.rawValue)
            return
        }
        if notificationPermissionReplies[origin] != nil {
            notificationPermissionReplies[origin, default: []].append(reply)
            return
        }
        notificationPermissionReplies[origin] = [reply]
        let decision = decidedNotificationPermission(current: current, allow: confirmNotification(origin: origin))
        state.setNotificationPermission(decision, origin: origin)
        for tab in state.tabs {
            tabs[tab.id]?.browser.setNotificationPermission(origin: origin, permission: decision.rawValue)
            tabs[tab.id]?.browser.replaceScripts(tab)
        }
        scheduleSave()
        let replies = notificationPermissionReplies.removeValue(forKey: origin) ?? []
        for reply in replies {
            reply(decision.rawValue)
        }
    }

    private func confirmNotification(origin: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = "\(origin) wants to show notifications."
        alert.addButton(withTitle: "Allow")
        alert.addButton(withTitle: "Don't Allow")
        NSApp.activate()
        return alert.runModal() == .alertFirstButtonReturn
    }

    private func noteNotificationPosted(tabID: UUID) {
        guard state.settings.showBadge, tabs[tabID]?.isVisible == false else { return }
        state.updateTab(tabID) { $0.hasUnseenChange = true }
        tabs[tabID]?.sync()
        scheduleSave()
    }

    private func openNotification(tab: String, note: String, origin: String) {
        guard let id = UUID(uuidString: tab), let controller = tabs[id] else { return }
        controller.show()
        if !note.isEmpty {
            controller.browser.dispatchNotificationClick(note: note, origin: origin)
        }
    }

    func togglePin(id: UUID) {
        state.updateTab(id) { $0.pinned.toggle() }
        tabs[id]?.sync()
        scheduleSave()
    }

    func toggleBookmark(id: UUID) {
        guard let tab = state.tab(id), !tab.isLauncher else { return }
        state.toggleBookmark(url: tab.address, title: tab.title)
        controllers.forEach { $0.sync() }
        scheduleSave()
    }

    func removeBookmark(id: UUID) {
        state.removeBookmark(id: id)
        controllers.forEach { $0.sync() }
        scheduleSave()
    }

    func finishedDownload(_ url: URL) {
        downloads.append(url)
        if downloads.count > 8 {
            downloads.removeFirst(downloads.count - 8)
        }
    }

    func alert(title: String, message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.runModal()
    }

    func popUpMenu(for id: UUID, in view: NSView) {
        tabs[id]?.popUpMenu(in: view)
    }

    func activateForBrowser() {
        if previousApp == nil {
            let front = NSWorkspace.shared.frontmostApplication
            if front?.processIdentifier != ProcessInfo.processInfo.processIdentifier {
                previousApp = front
            }
        }
        NSApp.activate()
    }

    func returnFocusIfIdle() {
        guard !controllers.contains(where: \.isVisible) else { return }
        if settingsWindow?.isVisible == true || scriptWindow?.isVisible == true { return }
        previousApp?.activate(options: [.activateAllWindows])
        previousApp = nil
    }

    func noteResize(id: UUID, width: Double, height: Double) {
        state.updateTab(id) { tab in
            tab.size.preset = .custom
            tab.size.customWidth = width
            tab.size.customHeight = height
        }
        scheduleSave()
    }

    func noteDetachedFrame(id: UUID, frame: NSRect) {
        state.updateTab(id) { tab in
            tab.detachedFrame = Rect(x: frame.origin.x, y: frame.origin.y, width: frame.width, height: frame.height)
        }
        scheduleSave()
    }

    func setDetached(_ id: UUID, _ detached: Bool) {
        state.updateTab(id) { $0.detached = detached }
        tabs[id]?.sync()
        if detached {
            tabs[id]?.show()
        }
        scheduleSave()
    }

    private func loadState(from url: URL) throws {
        do {
            state = try StateStore.load(from: url)
        } catch StateStoreError.corrupt {
            let broken = url.deletingPathExtension().appendingPathExtension("\(UUID().uuidString).broken.json")
            try FileManager.default.moveItem(at: url, to: broken)
            state = AppState.fresh()
            alert(title: "Started over", message: "Saved state could not be read. The old file was moved aside.")
        }
    }

    private func mount(_ tab: Tab) {
        let controller = TabController(id: tab.id)
        controller.connect(self)
        controller.installStatusItem()
        tabs[tab.id] = controller
        controller.sync()
    }

    private func compileAdBlock() {
        WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "MenubarXAds",
            encodedContentRuleList: AdBlock.ruleListJSON()
        ) { [weak self] list, error in
            DispatchQueue.main.async {
                guard let self else { return }
                self.web.ruleList = list
                self.web.adBlockError = error?.localizedDescription
                guard let list, self.state.settings.blocksAds else { return }
                for controller in self.controllers where controller.browser.installAdBlock(list) {
                    controller.browser.reload(fromOrigin: false)
                }
            }
        }
    }

    private func apply(_ settings: Settings) {
        let previous = state.settings
        state.settings = settings
        applyAppearance()
        updateHoverTimer()
        if previous.proxy != settings.proxy {
            controllers.forEach { $0.prepareForNewPage() }
            web.applyProxy(settings.proxy)
            controllers.forEach { $0.browser.reload(fromOrigin: false) }
        }
        if previous.blocksAds != settings.blocksAds, let list = web.ruleList {
            for controller in controllers {
                if settings.blocksAds {
                    controller.browser.installAdBlock(list)
                } else {
                    controller.browser.removeAdBlock(list)
                }
                controller.browser.reload(fromOrigin: false)
            }
        }
        controllers.forEach { $0.sync() }
        scheduleSave()
    }

    private func applyAppearance() {
        switch state.settings.appearance {
        case .system: NSApp.appearance = nil
        case .light: NSApp.appearance = NSAppearance(named: .aqua)
        case .dark: NSApp.appearance = NSAppearance(named: .darkAqua)
        }
    }

    private func scheduleSave() {
        saveTimer?.invalidate()
        saveTimer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: false) { [weak self] _ in
            self?.saveNow()
        }
    }

    private func saveNow() {
        saveTimer?.invalidate()
        saveTimer = nil
        guard let storeURL else { return }
        do {
            try StateStore.save(state, to: storeURL)
        } catch {
            alert(title: "Could not save", message: error.localizedDescription)
        }
    }

    private func updateHoverTimer() {
        hoverTimer?.invalidate()
        hoverTimer = nil
        hoverID = nil
        guard state.settings.openOnHover else { return }
        hoverTimer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in
            self?.pollHover()
        }
    }

    private func pollHover() {
        let point = NSEvent.mouseLocation
        guard let controller = controllers.first(where: { $0.pointerIsOverIcon(point) }) else {
            hoverID = nil
            return
        }
        if hoverID != controller.id {
            hoverID = controller.id
            hoverSince = Date()
            return
        }
        guard let hoverSince, Date().timeIntervalSince(hoverSince) > 0.35, !controller.isVisible else { return }
        controller.show()
        self.hoverSince = nil
    }

    private func toggleLast() {
        let id = lastShown ?? state.tabs.first?.id
        guard let id else { return }
        tabs[id]?.toggle()
    }

    private func installMonitors() {
        let mouse = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
            self?.hideIfClickedOutside()
            return event
        }
        let global = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            self?.hideIfClickedOutside()
        }
        let keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if self?.handleKey(event) == true { return nil }
            return event
        }
        monitors = [mouse, global as Any?, keys].compactMap { $0 }
    }

    private func hideIfClickedOutside() {
        if NSApp.modalWindow != nil { return }
        let point = NSEvent.mouseLocation
        if let window = settingsWindow, window.isVisible, window.frame.contains(point) { return }
        if let window = scriptWindow, window.isVisible, window.frame.contains(point) { return }
        for controller in controllers {
            guard controller.isVisible,
                  state.tab(controller.id)?.pinned != true,
                  state.tab(controller.id)?.detached != true else { continue }
            if controller.hit(point) { continue }
            controller.hide()
        }
    }

    private func handleKey(_ event: NSEvent) -> Bool {
        guard let window = event.window, let controller = controllers.first(where: { $0.owns(window) }) else {
            return false
        }
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask).subtracting(.capsLock)
        let command = flags.contains(.command)
        let shift = flags.contains(.shift)
        if event.keyCode == KeyCode.escape && !command && !shift && !flags.contains(.option) && !flags.contains(.control) {
            if state.settings.bossKeyHides {
                controller.hide()
                return true
            }
            return false
        }
        guard command, !flags.contains(.option), !flags.contains(.control) else { return false }
        let id = controller.id
        switch event.keyCode {
        case KeyCode.n where !shift:
            newTab(nil)
        case KeyCode.w where shift:
            closeTab(id)
        case KeyCode.h where shift:
            goHome(id)
        case KeyCode.w where !shift, KeyCode.h where !shift:
            controller.hide()
        case KeyCode.b where shift:
            toggleAddressBar(id)
        case KeyCode.l where !shift:
            focusAddress(id)
        case KeyCode.p where shift:
            togglePin(id: id)
        case KeyCode.d where shift:
            setDetached(id, state.tab(id)?.detached != true)
        case KeyCode.o where shift:
            openExternal(id)
        case KeyCode.r where shift:
            controller.browser.reload(fromOrigin: true)
        case KeyCode.r:
            controller.browser.reload(fromOrigin: false)
        case KeyCode.equal:
            zoom(id, delta: 0.1)
        case KeyCode.minus where !shift:
            zoom(id, delta: -0.1)
        case KeyCode.zero where !shift:
            resetZoom(id)
        case KeyCode.backtick:
            cycle(from: id, delta: shift ? -1 : 1)
        default:
            return false
        }
        return true
    }

    private func cycle(from id: UUID, delta: Int) {
        guard let index = state.tabs.firstIndex(where: { $0.id == id }) else { return }
        let next = (index + delta + state.tabs.count) % state.tabs.count
        let id = state.tabs[next].id
        lastShown = id
        tabs[id]?.show()
    }

    private func toggleAddressBar(_ id: UUID) {
        state.updateTab(id) { $0.showsAddressBar.toggle() }
        tabs[id]?.sync()
        scheduleSave()
    }

    private func focusAddress(_ id: UUID) {
        state.updateTab(id) { $0.showsAddressBar = true }
        tabs[id]?.sync()
        tabs[id]?.focusAddress()
        scheduleSave()
    }

    private func goHome(_ id: UUID) {
        switch startTarget(settings: state.settings, home: FileManager.default.homeDirectoryForCurrentUser) {
        case .launcher:
            submit(id: id, raw: "")
        case .url(let address):
            submit(id: id, raw: address)
        }
    }

    private func openExternal(_ id: UUID) {
        guard let address = state.tab(id)?.address, let url = URL(string: address), !url.absoluteString.isEmpty else { return }
        NSWorkspace.shared.open(url)
    }

    private func zoom(_ id: UUID, delta: Double) {
        state.updateTab(id) { $0.zoom = steppedZoom($0.zoom, delta: delta) }
        tabs[id]?.sync()
        scheduleSave()
    }

    private func resetZoom(_ id: UUID) {
        state.updateTab(id) { $0.zoom = 1 }
        tabs[id]?.sync()
        scheduleSave()
    }

    @objc func newTab(_ sender: Any?) {
        let tab = state.addTab(home: FileManager.default.homeDirectoryForCurrentUser)
        mount(tab)
        tabs[tab.id]?.show()
        scheduleSave()
    }

    @objc private func closeFromMenu(_ sender: Any?) {
        guard let id = token(sender)?.id else { return }
        closeTab(id)
    }

    private func closeTab(_ id: UUID) {
        tabs[id]?.teardown()
        tabs[id] = nil
        state.closeTab(id: id)
        if lastShown == id {
            lastShown = nil
        }
        for tab in state.tabs where tabs[tab.id] == nil {
            mount(tab)
        }
        returnFocusIfIdle()
        scheduleSave()
    }

    @objc private func pinFromMenu(_ sender: Any?) {
        guard let id = token(sender)?.id else { return }
        togglePin(id: id)
    }

    @objc private func detachFromMenu(_ sender: Any?) {
        guard let id = token(sender)?.id else { return }
        setDetached(id, state.tab(id)?.detached != true)
    }

    @objc private func addressBarFromMenu(_ sender: Any?) {
        guard let id = token(sender)?.id else { return }
        toggleAddressBar(id)
    }

    @objc private func homeFromMenu(_ sender: Any?) {
        guard let id = token(sender)?.id else { return }
        goHome(id)
    }

    @objc private func launcherFromMenu(_ sender: Any?) {
        guard let id = token(sender)?.id else { return }
        submit(id: id, raw: "")
    }

    @objc private func externalFromMenu(_ sender: Any?) {
        guard let id = token(sender)?.id else { return }
        openExternal(id)
    }

    @objc private func reloadFromMenu(_ sender: Any?) {
        guard let id = token(sender)?.id else { return }
        tabs[id]?.browser.reload(fromOrigin: false)
    }

    @objc private func userAgentFromMenu(_ sender: Any?) {
        guard let token = token(sender), let preset = UserAgentPreset(rawValue: token.value) else { return }
        state.updateTab(token.id) { $0.userAgent = preset }
        tabs[token.id]?.sync()
        tabs[token.id]?.browser.reload(fromOrigin: false)
        scheduleSave()
    }

    @objc private func customUserAgentFromMenu(_ sender: Any?) {
        guard let token = token(sender) else { return }
        let current = state.tab(token.id)?.customUserAgent ?? ""
        guard let text = askText(title: "Custom user agent", info: "Sent as the User-Agent header.", value: current) else { return }
        state.updateTab(token.id) { tab in
            tab.userAgent = .custom
            tab.customUserAgent = text
        }
        tabs[token.id]?.sync()
        tabs[token.id]?.browser.reload(fromOrigin: false)
        scheduleSave()
    }

    @objc private func sizeFromMenu(_ sender: Any?) {
        guard let token = token(sender), let preset = SizePreset(rawValue: token.value) else { return }
        state.updateTab(token.id) { tab in
            tab.size.preset = preset
            if let agent = userAgent(matching: preset) {
                tab.userAgent = agent
            }
        }
        tabs[token.id]?.sync()
        tabs[token.id]?.applySize()
        tabs[token.id]?.browser.reload(fromOrigin: false)
        scheduleSave()
    }

    @objc private func refreshFromMenu(_ sender: Any?) {
        guard let token = token(sender) else { return }
        let seconds = Int(token.value)
        state.updateTab(token.id) { $0.refreshSeconds = clampedRefresh(seconds) }
        tabs[token.id]?.sync()
        scheduleSave()
    }

    @objc private func muteFromMenu(_ sender: Any?) {
        guard let token = token(sender) else { return }
        state.updateTab(token.id) { $0.muted.toggle() }
        tabs[token.id]?.sync()
        scheduleSave()
    }

    @objc private func darkFromMenu(_ sender: Any?) {
        guard let token = token(sender) else { return }
        state.updateTab(token.id) { $0.darkPage.toggle() }
        if let updated = state.tab(token.id) {
            tabs[token.id]?.browser.refreshScripts(updated)
        }
        scheduleSave()
    }

    @objc private func iconFromMenu(_ sender: Any?) {
        guard let token = token(sender) else { return }
        let current = state.tab(token.id)?.iconText ?? ""
        guard let text = askText(
            title: "Status icon",
            info: "An emoji, or sf:symbol.name. Leave empty to use the site icon.",
            value: current
        ) else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        state.updateTab(token.id) { $0.iconText = trimmed.isEmpty ? nil : trimmed }
        tabs[token.id]?.sync()
        scheduleSave()
    }

    @objc private func scriptFromMenu(_ sender: Any?) {
        guard let token = token(sender), let tab = state.tab(token.id) else { return }
        let editor = scriptWindow ?? ScriptEditor()
        scriptWindow = editor
        editor.onSave = { [weak self] css, js in
            guard let self else { return }
            self.state.updateTab(token.id) { item in
                item.customCSS = css
                item.customJS = js
            }
            if let updated = self.state.tab(token.id) {
                self.tabs[token.id]?.browser.refreshScripts(updated)
            }
            self.scheduleSave()
        }
        NSApp.activate()
        editor.edit(css: tab.customCSS, js: tab.customJS)
    }

    @objc private func moveFromMenu(_ sender: Any?) {
        guard let token = token(sender), let delta = Int(token.value) else { return }
        state.moveTab(id: token.id, by: delta)
        rebuildStatusItems()
        scheduleSave()
    }

    @objc private func copyAddress(_ sender: Any?) {
        guard let id = token(sender)?.id, let address = state.tab(id)?.address else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(address, forType: .string)
    }

    @objc private func revealDownload(_ sender: Any?) {
        guard let token = token(sender) else { return }
        if let url = downloads.first(where: { $0.path == token.value }) {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        } else {
            let folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
            if let folder { NSWorkspace.shared.open(folder) }
        }
    }

    @objc func showSettings(_ sender: Any?) {
        let window = settingsWindow ?? SettingsWindow(settings: state.settings)
        settingsWindow = window
        window.onChange = { [weak self] settings in self?.apply(settings) }
        NSApp.activate()
        window.show(state.settings, adBlockError: web.adBlockError)
    }

    @objc func showAbout(_ sender: Any?) {
        NSApp.activate()
        NSApp.orderFrontStandardAboutPanel(options: [
            .applicationName: "MenubarX",
            .applicationVersion: "0.1.0",
            .credits: NSAttributedString(string: "An independent menu-bar browser. Not the Setapp app, and not affiliated with its author."),
        ])
    }

    func menu(for id: UUID) -> NSMenu {
        guard let tab = state.tab(id) else { return NSMenu() }
        let menu = NSMenu()
        menu.addItem(item("New Tab", #selector(newTab(_:)), id, "n"))
        menu.addItem(item("Close Tab", #selector(closeFromMenu(_:)), id, "w", shift: true))
        menu.addItem(.separator())
        menu.addItem(checked("Address Bar", #selector(addressBarFromMenu(_:)), id, on: tab.showsAddressBar, key: "b", shift: true))
        menu.addItem(checked("Pin Window", #selector(pinFromMenu(_:)), id, on: tab.pinned, key: "p", shift: true))
        menu.addItem(checked("Detach Window", #selector(detachFromMenu(_:)), id, on: tab.detached, key: "d", shift: true))
        menu.addItem(item("Home", #selector(homeFromMenu(_:)), id, "h", shift: true))
        menu.addItem(item("Launcher", #selector(launcherFromMenu(_:)), id))
        menu.addItem(item("Open in Browser", #selector(externalFromMenu(_:)), id, "o", shift: true))
        menu.addItem(item("Reload", #selector(reloadFromMenu(_:)), id, "r"))
        menu.addItem(item("Copy Address", #selector(copyAddress(_:)), id))
        menu.addItem(.separator())
        menu.addItem(submenu("User Agent", userAgentMenu(tab)))
        menu.addItem(submenu("Window Size", sizeMenu(tab)))
        menu.addItem(submenu("Auto Refresh", refreshMenu(tab)))
        menu.addItem(checked("Mute", #selector(muteFromMenu(_:)), id, on: tab.muted))
        menu.addItem(checked("Dark Page", #selector(darkFromMenu(_:)), id, on: tab.darkPage))
        menu.addItem(item("Status Icon…", #selector(iconFromMenu(_:)), id))
        menu.addItem(item("Page CSS and JavaScript…", #selector(scriptFromMenu(_:)), id))
        menu.addItem(.separator())
        menu.addItem(moveItem("Move Left", id, -1))
        menu.addItem(moveItem("Move Right", id, 1))
        if !downloads.isEmpty {
            menu.addItem(.separator())
            menu.addItem(submenu("Downloads", downloadMenu(id)))
        }
        menu.addItem(.separator())
        menu.addItem(item("Settings…", #selector(showSettings(_:)), id, ","))
        menu.addItem(item("About MenubarX", #selector(showAbout(_:)), id))
        let quit = NSMenuItem(title: "Quit MenubarX", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        quit.target = NSApp
        menu.addItem(quit)
        return menu
    }

    private func userAgentMenu(_ tab: Tab) -> NSMenu {
        let menu = NSMenu()
        for preset in UserAgentPreset.allCases where preset != .custom {
            let entry = checked(preset.title, #selector(userAgentFromMenu(_:)), tab.id, on: tab.userAgent == preset)
            entry.representedObject = MenuToken(tab.id, preset.rawValue)
            menu.addItem(entry)
        }
        let custom = checked("Custom…", #selector(customUserAgentFromMenu(_:)), tab.id, on: tab.userAgent == .custom)
        menu.addItem(custom)
        return menu
    }

    private func sizeMenu(_ tab: Tab) -> NSMenu {
        let menu = NSMenu()
        for preset in SizePreset.allCases where preset != .custom {
            let entry = checked(preset.title, #selector(sizeFromMenu(_:)), tab.id, on: tab.size.preset == preset)
            entry.representedObject = MenuToken(tab.id, preset.rawValue)
            menu.addItem(entry)
        }
        if tab.size.preset == .custom {
            let custom = NSMenuItem(title: "Custom", action: nil, keyEquivalent: "")
            custom.state = .on
            menu.addItem(custom)
        }
        return menu
    }

    private func refreshMenu(_ tab: Tab) -> NSMenu {
        let menu = NSMenu()
        let choices: [(String, Int)] = [
            ("Off", 0), ("5 seconds", 5), ("15 seconds", 15), ("30 seconds", 30),
            ("1 minute", 60), ("5 minutes", 300), ("15 minutes", 900), ("30 minutes", 1800),
        ]
        for choice in choices {
            let selected = (tab.refreshSeconds ?? 0) == choice.1
            let entry = checked(choice.0, #selector(refreshFromMenu(_:)), tab.id, on: selected)
            entry.representedObject = MenuToken(tab.id, String(choice.1))
            menu.addItem(entry)
        }
        return menu
    }

    private func downloadMenu(_ id: UUID) -> NSMenu {
        let menu = NSMenu()
        for url in downloads.reversed() {
            let entry = item(url.lastPathComponent, #selector(revealDownload(_:)), id)
            entry.representedObject = MenuToken(id, url.path)
            menu.addItem(entry)
        }
        return menu
    }

    private func item(_ title: String, _ action: Selector, _ id: UUID, _ key: String = "", shift: Bool = false) -> NSMenuItem {
        let entry = NSMenuItem(title: title, action: action, keyEquivalent: key)
        entry.target = self
        entry.representedObject = MenuToken(id)
        if !key.isEmpty {
            entry.keyEquivalentModifierMask = shift ? [.command, .shift] : [.command]
        }
        return entry
    }

    private func checked(
        _ title: String,
        _ action: Selector,
        _ id: UUID,
        on: Bool,
        key: String = "",
        shift: Bool = false
    ) -> NSMenuItem {
        let entry = item(title, action, id, key, shift: shift)
        entry.state = on ? .on : .off
        return entry
    }

    private func moveItem(_ title: String, _ id: UUID, _ delta: Int) -> NSMenuItem {
        let entry = item(title, #selector(moveFromMenu(_:)), id)
        entry.representedObject = MenuToken(id, String(delta))
        return entry
    }

    private func submenu(_ title: String, _ submenu: NSMenu) -> NSMenuItem {
        let entry = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        entry.submenu = submenu
        return entry
    }

    private func token(_ sender: Any?) -> MenuToken? {
        (sender as? NSMenuItem)?.representedObject as? MenuToken
    }

    private func askText(title: String, info: String, value: String) -> String? {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = info
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
        field.stringValue = value
        alert.accessoryView = field
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")
        alert.window.initialFirstResponder = field
        NSApp.activate()
        guard alert.runModal() == .alertFirstButtonReturn else { return nil }
        return field.stringValue
    }

    private func rebuildStatusItems() {
        let ordered = controllers
        ordered.forEach { $0.removeStatusItem() }
        for controller in ordered {
            controller.installStatusItem()
            controller.sync()
        }
    }

    private func installMainMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        let about = NSMenuItem(title: "About MenubarX", action: #selector(showAbout(_:)), keyEquivalent: "")
        about.target = self
        appMenu.addItem(about)
        appMenu.addItem(.separator())
        let settings = NSMenuItem(title: "Settings…", action: #selector(showSettings(_:)), keyEquivalent: ",")
        settings.target = self
        appMenu.addItem(settings)
        appMenu.addItem(.separator())
        let quit = NSMenuItem(title: "Quit MenubarX", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        quit.target = NSApp
        appMenu.addItem(quit)
        appItem.submenu = appMenu
        main.addItem(appItem)

        let editItem = NSMenuItem()
        let edit = NSMenu(title: "Edit")
        edit.addItem(NSMenuItem(title: "Undo", action: Selector(("undo:")), keyEquivalent: "z"))
        edit.addItem(NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z"))
        edit.addItem(.separator())
        edit.addItem(NSMenuItem(title: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
        edit.addItem(NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
        edit.addItem(NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
        edit.addItem(NSMenuItem(title: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
        editItem.submenu = edit
        main.addItem(editItem)
        NSApp.mainMenu = main
    }
}
