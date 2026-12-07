import AppKit

@main
@MainActor
enum DeskMopApp {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        let showsDock = delegate.model.config.showDockIcon
        app.setActivationPolicy(showsDock ? .regular : .accessory)
        withExtendedLifetime(delegate) {
            app.run()
        }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let model = AppModel()
    private var chrome: MenuBarController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let chrome = MenuBarController(model: model)
        self.chrome = chrome
        model.onChromeChange = { [weak chrome] in
            chrome?.sync()
        }
        model.presentPanel = { [weak chrome] in
            chrome?.togglePanel(forceOpen: true)
        }
        model.start()
        chrome.sync()
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        model.turnOff()
        return .terminateNow
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        model.presentPanel?()
        return true
    }
}
