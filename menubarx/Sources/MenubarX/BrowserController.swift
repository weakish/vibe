import AppKit
import MenubarXCore
import WebKit

final class BrowserController: NSViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, NSTextFieldDelegate, WKScriptMessageHandlerWithReply {
    let tabID: UUID
    weak var app: AppDelegate?
    let home = HomeView()

    private let toolbar = NSView()
    private let webContainer = NSView()
    private let addressField = NSTextField()
    private var backButton: NSButton!
    private var forwardButton: NSButton!
    private var reloadButton: NSButton!
    private var starButton: NSButton!
    private var pinButton: NSButton!
    private var toolbarHeight: NSLayoutConstraint!
    private var webView: WKWebView?
    private var loadingURL: URL?
    private var failedURL: URL?
    private var appliedMute: Bool?
    private var rulesInstalled = false
    private var pendingDownloads: [ObjectIdentifier: URL] = [:]

    init(tabID: UUID) {
        self.tabID = tabID
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    override func loadView() {
        let root = NSView()
        view = root
        toolbar.translatesAutoresizingMaskIntoConstraints = false
        webContainer.translatesAutoresizingMaskIntoConstraints = false
        home.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(toolbar)
        root.addSubview(webContainer)
        root.addSubview(home)

        backButton = symbolButton(symbol: "chevron.left", action: #selector(goBack(_:)), target: self, tooltip: "Back")
        forwardButton = symbolButton(symbol: "chevron.right", action: #selector(goForward(_:)), target: self, tooltip: "Forward")
        reloadButton = symbolButton(symbol: "arrow.clockwise", action: #selector(reload(_:)), target: self, tooltip: "Reload")
        starButton = symbolButton(symbol: "star", action: #selector(toggleBookmark(_:)), target: self, tooltip: "Bookmark")
        pinButton = symbolButton(symbol: "pin", action: #selector(togglePin(_:)), target: self, tooltip: "Pin Window")
        let more = symbolButton(symbol: "ellipsis", action: #selector(showMenu(_:)), target: self, tooltip: "Window Options")

        addressField.placeholderString = "Search or enter an address"
        addressField.delegate = self
        addressField.translatesAutoresizingMaskIntoConstraints = false
        addressField.bezelStyle = .roundedBezel
        addressField.font = .systemFont(ofSize: 13)
        addressField.setContentHuggingPriority(.defaultLow, for: .horizontal)
        addressField.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        let stack = NSStackView(views: [backButton, forwardButton, reloadButton, addressField, starButton, pinButton, more])
        stack.orientation = .horizontal
        stack.spacing = 4
        stack.edgeInsets = NSEdgeInsets(top: 6, left: 8, bottom: 6, right: 8)
        stack.alignment = .centerY
        stack.translatesAutoresizingMaskIntoConstraints = false
        toolbar.addSubview(stack)

        toolbarHeight = toolbar.heightAnchor.constraint(equalToConstant: 0)
        NSLayoutConstraint.activate([
            toolbar.topAnchor.constraint(equalTo: root.topAnchor),
            toolbar.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            toolbar.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            toolbarHeight,
            stack.topAnchor.constraint(equalTo: toolbar.topAnchor),
            stack.leadingAnchor.constraint(equalTo: toolbar.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: toolbar.trailingAnchor),
            stack.bottomAnchor.constraint(equalTo: toolbar.bottomAnchor),
            webContainer.topAnchor.constraint(equalTo: toolbar.bottomAnchor),
            webContainer.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            webContainer.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            webContainer.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            home.topAnchor.constraint(equalTo: toolbar.bottomAnchor),
            home.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            home.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            home.bottomAnchor.constraint(equalTo: root.bottomAnchor),
        ])

        home.onSubmit = { [weak self] raw in
            guard let self else { return }
            self.app?.submit(id: self.tabID, raw: raw)
        }
        home.onOpen = { [weak self] url in
            guard let self else { return }
            self.app?.submit(id: self.tabID, raw: url)
        }
        home.onRemoveBookmark = { [weak self] id in
            self?.app?.removeBookmark(id)
        }
    }

    func render(_ tab: Tab, bookmarks: [Bookmark], bookmarked: Bool, loadPage: Bool) {
        loadViewIfNeeded()
        toolbarHeight.constant = tab.showsAddressBar ? 40 : 0
        toolbar.isHidden = !tab.showsAddressBar
        if addressField.currentEditor() == nil {
            addressField.stringValue = tab.address
        }
        pinButton.image = symbolImage(tab.pinned ? "pin.fill" : "pin", description: "Pin Window")
        starButton.image = symbolImage(bookmarked ? "star.fill" : "star", description: "Bookmark")
        home.isHidden = !tab.isLauncher
        webContainer.isHidden = tab.isLauncher
        if tab.isLauncher {
            home.reload(bookmarks: bookmarks)
        }
        guard !tab.isLauncher, loadPage else {
            unload()
            return
        }
        ensureWebView(tab)
        applyRuntime(tab)
        ensureLoaded(tab)
    }

    func focusAddress() {
        loadViewIfNeeded()
        toolbar.isHidden = false
        toolbarHeight.constant = 40
        view.layoutSubtreeIfNeeded()
        view.window?.makeFirstResponder(addressField)
        addressField.selectText(nil)
    }

    func reload(fromOrigin: Bool) {
        guard let webView else { return }
        if let failedURL {
            load(failedURL, fromOrigin: fromOrigin)
        } else if fromOrigin {
            webView.reloadFromOrigin()
        } else if webView.url == nil, let loadingURL {
            load(loadingURL)
        } else {
            webView.reload()
        }
    }

    func unload() {
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: notificationMessageHandler, contentWorld: .page)
        webView?.navigationDelegate = nil
        webView?.uiDelegate = nil
        webView?.stopLoading()
        webView?.removeFromSuperview()
        webView = nil
        loadingURL = nil
        failedURL = nil
        appliedMute = nil
        rulesInstalled = false
    }

    @discardableResult
    func installAdBlock(_ list: WKContentRuleList) -> Bool {
        guard let webView, !rulesInstalled else { return false }
        webView.configuration.userContentController.add(list)
        rulesInstalled = true
        return true
    }

    func removeAdBlock(_ list: WKContentRuleList) {
        guard let webView, rulesInstalled else { return }
        webView.configuration.userContentController.remove(list)
        rulesInstalled = false
    }

    func refreshScripts(_ tab: Tab) {
        guard let webView else { return }
        installScripts(tab, in: webView.configuration.userContentController)
        reload(fromOrigin: false)
    }

    func replaceScripts(_ tab: Tab) {
        guard let webView else { return }
        installScripts(tab, in: webView.configuration.userContentController)
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard let app, let webView, message.webView === webView else {
            replyHandler(["ok": false], nil)
            return
        }
        let frameOrigin = message.frameInfo.securityOrigin
        let origin = notificationOrigin(scheme: frameOrigin.protocol, host: frameOrigin.host, port: frameOrigin.port)
        app.handleNotification(tabID: tabID, fields: stringFields(message.body), origin: origin) { reply in
            replyHandler(reply, nil)
        }
    }

    func setNotificationPermission(origin: String, permission: String) {
        evaluateNotificationScript(
            "globalThis.menubarXSetNotificationPermission?.(\(jsonStringLiteral(origin)), \(jsonStringLiteral(permission)))",
            origin: origin
        )
    }

    func dispatchNotificationClick(note: String, origin: String) {
        evaluateNotificationScript("globalThis.menubarXNotificationClicked?.(\(jsonStringLiteral(note)))", origin: origin)
    }

    private func evaluateNotificationScript(_ script: String, origin: String) {
        guard let webView, let url = webView.url, notificationOrigin(of: url.absoluteString) == origin else { return }
        let source = "if (location.origin === \(jsonStringLiteral(origin))) { \(script) }"
        webView.evaluateJavaScript(source, completionHandler: nil)
    }

    private func installScripts(_ tab: Tab, in content: WKUserContentController) {
        content.removeAllUserScripts()
        let permissions = app?.state.notificationPermissions ?? [:]
        for script in pageScripts(for: tab, notificationPermissions: permissions) {
            content.addUserScript(script)
        }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            app?.submit(id: tabID, raw: addressField.stringValue)
            return true
        }
        return false
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard let url = webView.url, url.scheme == "http" || url.scheme == "https" || url.isFileURL else { return }
        failedURL = nil
        loadingURL = url
        app?.committed(id: tabID, url: url)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        backButton.isEnabled = webView.canGoBack
        forwardButton.isEnabled = webView.canGoForward
        reloadButton.image = symbolImage("arrow.clockwise", description: "Reload")
        guard failedURL == nil, let page = webView.url else { return }
        let title = webView.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !title.isEmpty {
            app?.retitle(id: tabID, title: title)
        }
        webView.evaluateJavaScript(faviconScript()) { [weak self, weak webView] result, _ in
            guard let self, let webView, self.webView === webView, webView.url == page else { return }
            let hint = result as? String
            self.app?.faviconHint(id: self.tabID, page: page, hint: hint)
        }
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        reloadButton.image = symbolImage("xmark", description: "Stop")
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showFailure(error, url: webView.url)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showFailure(error, url: loadingURL)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        if navigationAction.targetFrame == nil {
            decisionHandler(.cancel)
            webView.load(navigationAction.request)
            return
        }
        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let directory = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Downloads")
        let destination = downloadURL(directory: directory, suggested: suggestedFilename) {
            FileManager.default.fileExists(atPath: $0.path)
        }
        pendingDownloads[ObjectIdentifier(download)] = destination
        completionHandler(destination)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let url = pendingDownloads.removeValue(forKey: ObjectIdentifier(download)) {
            app?.finishedDownload(url)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        pendingDownloads.removeValue(forKey: ObjectIdentifier(download))
        app?.alert(title: "Download failed", message: error.localizedDescription)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if navigationAction.targetFrame == nil {
            webView.load(navigationAction.request)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = frame.securityOrigin.host
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.runModal()
        completionHandler()
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = frame.securityOrigin.host
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = prompt
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        if alert.runModal() == .alertFirstButtonReturn {
            completionHandler(field.stringValue)
        } else {
            completionHandler(nil)
        }
    }

    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        let device: String
        switch type {
        case .camera: device = "camera"
        case .microphone: device = "microphone"
        case .cameraAndMicrophone: device = "camera and microphone"
        @unknown default: device = "camera or microphone"
        }
        decisionHandler(confirm("\(origin.host) wants to use the \(device).") ? .grant : .deny)
    }

    func webView(
        _ webView: WKWebView,
        requestGeolocationPermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(confirm("\(origin.host) wants to use your location.") ? .grant : .deny)
    }

    @objc private func goBack(_ sender: Any?) { webView?.goBack() }
    @objc private func goForward(_ sender: Any?) { webView?.goForward() }

    @objc private func reload(_ sender: Any?) {
        if webView?.isLoading == true {
            webView?.stopLoading()
        } else {
            reload(fromOrigin: false)
        }
    }

    @objc private func toggleBookmark(_ sender: Any?) { app?.toggleBookmark(id: tabID) }
    @objc private func togglePin(_ sender: Any?) { app?.togglePin(id: tabID) }

    @objc private func showMenu(_ sender: NSButton) {
        app?.popUpMenu(for: tabID, in: sender)
    }

    private func ensureWebView(_ tab: Tab) {
        guard webView == nil, let app else { return }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = app.web.store
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        let content = WKUserContentController()
        installScripts(tab, in: content)
        appliedMute = tab.muted
        if app.state.settings.blocksAds, let list = app.web.ruleList {
            content.add(list)
            rulesInstalled = true
        }
        configuration.userContentController = content
        content.addScriptMessageHandler(self, contentWorld: .page, name: notificationMessageHandler)
        let web = WKWebView(frame: webContainer.bounds, configuration: configuration)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.allowsMagnification = false
        web.isInspectable = true
        web.autoresizingMask = [.width, .height]
        webContainer.addSubview(web)
        webView = web
    }

    private func applyRuntime(_ tab: Tab) {
        guard let webView else { return }
        webView.customUserAgent = tab.resolvedUserAgent
        webView.pageZoom = CGFloat(tab.zoom)
        if appliedMute != tab.muted {
            appliedMute = tab.muted
            installScripts(tab, in: webView.configuration.userContentController)
            webView.evaluateJavaScript(
                "globalThis.menubarXSetMuted?.(\(tab.muted))",
                in: nil,
                in: mediaContentWorld,
                completionHandler: nil
            )
        }
    }

    private func ensureLoaded(_ tab: Tab) {
        guard let url = URL(string: tab.address) else { return }
        if webView?.url == url || loadingURL == url {
            return
        }
        load(url)
    }

    private func load(_ url: URL, fromOrigin: Bool = false) {
        loadingURL = url
        failedURL = nil
        guard let webView else { return }
        if url.isFileURL {
            webView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        } else {
            let policy: URLRequest.CachePolicy = fromOrigin ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy
            webView.load(URLRequest(url: url, cachePolicy: policy))
        }
    }

    private func showFailure(_ error: Error, url: URL?) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        guard failedURL == nil else { return }
        failedURL = ns.userInfo[NSURLErrorFailingURLErrorKey] as? URL ?? url ?? loadingURL
        reloadButton.image = symbolImage("arrow.clockwise", description: "Reload")
        let message = ns.localizedDescription
        let html = """
        <!doctype html><meta charset="utf-8">
        <body style="font: -apple-system; margin: 24px; color: CanvasText; background: Canvas">
        <h2 style="font-weight: 600">Can't open this page</h2>
        <p>\(escapeHTML(message))</p>
        </body>
        """
        webView?.loadHTMLString(html, baseURL: nil)
    }

    private func confirm(_ message: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "Allow")
        alert.addButton(withTitle: "Don't Allow")
        return alert.runModal() == .alertFirstButtonReturn
    }
}

private func stringFields(_ body: Any) -> [String: String] {
    guard let object = body as? [String: Any] else { return [:] }
    var fields: [String: String] = [:]
    for (key, value) in object {
        if let string = value as? String {
            fields[key] = string
        }
    }
    return fields
}

private func escapeHTML(_ text: String) -> String {
    text
        .replacingOccurrences(of: "&", with: "&amp;")
        .replacingOccurrences(of: "<", with: "&lt;")
        .replacingOccurrences(of: ">", with: "&gt;")
}
