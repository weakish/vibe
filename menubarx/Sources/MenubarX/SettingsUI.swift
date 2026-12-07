import AppKit
import MenubarXCore
import ServiceManagement

enum LoginItemError: LocalizedError {
    case needsBundle

    var errorDescription: String? {
        "Package MenubarX as an app before turning on launch at login."
    }
}

enum LoginItem {
    static func setEnabled(_ enabled: Bool) throws {
        guard Bundle.main.bundleURL.pathExtension == "app" else {
            throw LoginItemError.needsBundle
        }
        if enabled {
            try SMAppService.mainApp.register()
        } else {
            try SMAppService.mainApp.unregister()
        }
    }
}

final class SettingsWindow: NSWindow, NSTextFieldDelegate {
    var onChange: ((Settings) -> Void)?
    private var settings: Settings
    private let searchEngine = NSPopUpButton()
    private let userAgent = NSPopUpButton()
    private let size = NSPopUpButton()
    private let appearance = NSPopUpButton()
    private let proxyKind = NSPopUpButton()
    private let homepage = NSTextField()
    private let proxyHost = NSTextField()
    private let proxyPort = NSTextField()
    private let proxyUser = NSTextField()
    private let proxyPassword = NSSecureTextField()
    private let hideBar = NSButton(checkboxWithTitle: "Hide the address bar after leaving the launcher", target: nil, action: nil)
    private let hover = NSButton(checkboxWithTitle: "Open the window when the pointer rests on the icon", target: nil, action: nil)
    private let unload = NSButton(checkboxWithTitle: "Unload the page when the window closes", target: nil, action: nil)
    private let boss = NSButton(checkboxWithTitle: "Escape hides the window", target: nil, action: nil)
    private let badge = NSButton(checkboxWithTitle: "Badge the icon when a hidden page changes title", target: nil, action: nil)
    private let ads = NSButton(checkboxWithTitle: "Block common third-party ad hosts", target: nil, action: nil)
    private let login = NSButton(checkboxWithTitle: "Launch at login", target: nil, action: nil)
    private let bartender = NSButton(
        checkboxWithTitle: "Open the window at the pointer when Bartender parks the icon",
        target: nil,
        action: nil
    )
    private let adStatus = NSTextField(wrappingLabelWithString: "")

    init(settings: Settings) {
        self.settings = settings
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 560, height: 728),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        title = "Settings"
        isReleasedWhenClosed = false
        fillPopups()
        read(settings)
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
        stack.translatesAutoresizingMaskIntoConstraints = false
        for row in formRows() {
            stack.addArrangedSubview(row)
        }
        let help = NSTextField(wrappingLabelWithString: Self.shortcutHelp)
        help.preferredMaxLayoutWidth = 510
        help.textColor = .secondaryLabelColor
        stack.addArrangedSubview(help)
        adStatus.preferredMaxLayoutWidth = 510
        adStatus.textColor = .secondaryLabelColor
        stack.addArrangedSubview(adStatus)

        let container = NSView()
        container.addSubview(stack)
        contentView = container
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: container.topAnchor),
            stack.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: container.trailingAnchor),
        ])
        for control in [searchEngine, userAgent, size, appearance, proxyKind] {
            control.target = self
            control.action = #selector(changed(_:))
            control.translatesAutoresizingMaskIntoConstraints = false
            control.widthAnchor.constraint(equalToConstant: 220).isActive = true
        }
        for field in [homepage, proxyHost, proxyPort, proxyUser, proxyPassword] {
            field.target = self
            field.delegate = self
            field.action = #selector(changed(_:))
            field.translatesAutoresizingMaskIntoConstraints = false
            field.widthAnchor.constraint(equalToConstant: 220).isActive = true
        }
        for box in [hideBar, hover, unload, boss, badge, ads, login, bartender] {
            box.target = self
            box.action = #selector(changed(_:))
        }
        center()
    }

    func show(_ settings: Settings, adBlockError: String?) {
        self.settings = settings
        read(settings)
        adStatus.stringValue = adBlockError.map { "Ad block rules did not compile: \($0)" } ?? ""
        makeKeyAndOrderFront(nil)
    }

    private func formRows() -> [NSView] {
        [
            row("Search", searchEngine),
            row("Homepage", homepage),
            row("Default agent", userAgent),
            row("Default size", size),
            row("Appearance", appearance),
            hideBar, hover, unload, boss, badge, ads, login, bartender,
            row("Proxy", proxyKind),
            row("Proxy host", proxyHost),
            row("Proxy port", proxyPort),
            row("Proxy user", proxyUser),
            row("Proxy password", proxyPassword),
        ]
    }

    private func row(_ label: String, _ control: NSView) -> NSView {
        let title = NSTextField(labelWithString: label)
        title.alignment = .right
        title.translatesAutoresizingMaskIntoConstraints = false
        title.widthAnchor.constraint(equalToConstant: 120).isActive = true
        let line = NSStackView(views: [title, control])
        line.orientation = .horizontal
        line.alignment = .centerY
        line.spacing = 8
        return line
    }

    private func fillPopups() {
        fill(searchEngine, SearchEngine.allCases.map { ($0.title, $0.rawValue) })
        fill(userAgent, UserAgentPreset.allCases.filter { $0 != .custom }.map { ($0.title, $0.rawValue) })
        fill(size, SizePreset.allCases.filter { $0 != .custom }.map { ($0.title, $0.rawValue) })
        fill(appearance, Appearance.allCases.map { ($0.title, $0.rawValue) })
        fill(proxyKind, ProxyKind.allCases.map { ($0.title, $0.rawValue) })
    }

    private func fill(_ popup: NSPopUpButton, _ items: [(String, String)]) {
        popup.removeAllItems()
        for item in items {
            popup.addItem(withTitle: item.0)
            popup.lastItem?.representedObject = item.1
        }
    }

    private func read(_ settings: Settings) {
        select(searchEngine, settings.searchEngine.rawValue)
        select(userAgent, settings.defaultUserAgent == .custom ? UserAgentPreset.safariIPhone.rawValue : settings.defaultUserAgent.rawValue)
        select(size, settings.defaultSize == .custom ? SizePreset.iPhone.rawValue : settings.defaultSize.rawValue)
        select(appearance, settings.appearance.rawValue)
        select(proxyKind, settings.proxy.kind.rawValue)
        homepage.stringValue = settings.homepageURL
        proxyHost.stringValue = settings.proxy.host
        proxyPort.stringValue = String(settings.proxy.port)
        proxyUser.stringValue = settings.proxy.username
        proxyPassword.stringValue = settings.proxy.password
        hideBar.state = settings.hideAddressBarAfterNavigation ? .on : .off
        hover.state = settings.openOnHover ? .on : .off
        unload.state = settings.unloadWhenHidden ? .on : .off
        boss.state = settings.bossKeyHides ? .on : .off
        badge.state = settings.showBadge ? .on : .off
        ads.state = settings.blocksAds ? .on : .off
        login.state = settings.launchAtLogin ? .on : .off
        bartender.state = settings.bartenderCompatibility ? .on : .off
    }

    private func select(_ popup: NSPopUpButton, _ raw: String) {
        let index = popup.itemArray.firstIndex { $0.representedObject as? String == raw } ?? 0
        popup.selectItem(at: index)
    }

    func controlTextDidEndEditing(_ obj: Notification) {
        changed(obj.object as Any)
    }

    @objc private func changed(_ sender: Any?) {
        if (sender as AnyObject?) === login {
            let enable = login.state == .on
            do {
                try LoginItem.setEnabled(enable)
            } catch {
                login.state = settings.launchAtLogin ? .on : .off
                onChange?(settings)
                NSAlert(error: error as NSError).runModal()
                return
            }
        }
        var next = settings
        next.searchEngine = SearchEngine(rawValue: raw(searchEngine)) ?? next.searchEngine
        next.homepageURL = homepage.stringValue
        next.defaultUserAgent = UserAgentPreset(rawValue: raw(userAgent)) ?? next.defaultUserAgent
        next.defaultSize = SizePreset(rawValue: raw(size)) ?? next.defaultSize
        next.appearance = Appearance(rawValue: raw(appearance)) ?? next.appearance
        next.hideAddressBarAfterNavigation = hideBar.state == .on
        next.openOnHover = hover.state == .on
        next.unloadWhenHidden = unload.state == .on
        next.bossKeyHides = boss.state == .on
        next.showBadge = badge.state == .on
        next.blocksAds = ads.state == .on
        next.launchAtLogin = login.state == .on
        next.bartenderCompatibility = bartender.state == .on
        var proxy = next.proxy
        proxy.kind = ProxyKind(rawValue: raw(proxyKind)) ?? proxy.kind
        proxy.host = proxyHost.stringValue
        if let port = Int(proxyPort.stringValue), (1...65535).contains(port) {
            proxy.port = port
        }
        proxy.username = proxyUser.stringValue
        proxy.password = proxyPassword.stringValue
        next.proxy = proxy
        settings = next
        onChange?(next)
    }

    private func raw(_ popup: NSPopUpButton) -> String {
        popup.selectedItem?.representedObject as? String ?? ""
    }

    private static let shortcutHelp = """
    Shortcuts while a page window is key: ⌘N new tab, ⌘W or ⌘H hide, ⌘⇧W close tab, \
    ⌘⇧B address bar, ⌘L focus address, ⌘⇧P pin, ⌘⇧D detach, ⌘⇧H home, ⌘⇧O open in browser, \
    ⌘R reload, ⌘⇧R reload without cache, ⌘+ ⌘- ⌘0 zoom, ⌘` next tab, Escape hides. \
    Option-X toggles the last window from anywhere.
    """
}

final class ScriptEditor: NSWindow {
    var onSave: ((String, String) -> Void)?
    private let css = NSTextView()
    private let js = NSTextView()

    init() {
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 520, height: 420),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        title = "Page CSS and JavaScript"
        isReleasedWhenClosed = false
        let cssScroll = scroll(css)
        let jsScroll = scroll(js)
        let save = NSButton(title: "Save", target: self, action: #selector(save(_:)))
        save.bezelStyle = .rounded
        save.keyEquivalent = "\r"
        let stack = NSStackView(views: [
            NSTextField(labelWithString: "CSS"),
            cssScroll,
            NSTextField(labelWithString: "JavaScript"),
            jsScroll,
            save,
        ])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
        stack.translatesAutoresizingMaskIntoConstraints = false
        cssScroll.translatesAutoresizingMaskIntoConstraints = false
        jsScroll.translatesAutoresizingMaskIntoConstraints = false
        contentView = NSView()
        contentView?.addSubview(stack)
        guard let content = contentView else { return }
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: content.topAnchor),
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            stack.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            cssScroll.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -24),
            cssScroll.heightAnchor.constraint(equalToConstant: 120),
            jsScroll.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -24),
            jsScroll.heightAnchor.constraint(equalToConstant: 120),
        ])
        center()
    }

    func edit(css: String, js: String) {
        self.css.string = css
        self.js.string = js
        makeKeyAndOrderFront(nil)
    }

    private func scroll(_ text: NSTextView) -> NSScrollView {
        text.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        text.isRichText = false
        text.isAutomaticQuoteSubstitutionEnabled = false
        text.isVerticallyResizable = true
        text.isHorizontallyResizable = false
        text.autoresizingMask = [.width]
        text.textContainer?.widthTracksTextView = true
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        scroll.documentView = text
        return scroll
    }

    @objc private func save(_ sender: Any?) {
        onSave?(css.string, js.string)
        orderOut(nil)
    }
}
