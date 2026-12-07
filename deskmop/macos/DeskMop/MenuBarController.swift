import AppKit
import SwiftUI

@MainActor
final class MenuBarController: NSObject {
    private let model: AppModel
    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let panel: NSPanel
    private let host: NSHostingView<PanelView>
    private var monitors: [Any] = []

    init(model: AppModel) {
        self.model = model
        host = NSHostingView(rootView: PanelView(model: model))
        panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 380, height: 680),
            styleMask: [.titled, .closable, .fullSizeContentView, .utilityWindow],
            backing: .buffered,
            defer: false
        )
        super.init()
        panel.contentView = host
        panel.title = "DeskMop"
        panel.titlebarAppearsTransparent = true
        panel.titleVisibility = .hidden
        panel.isFloatingPanel = true
        panel.level = .popUpMenu
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.standardWindowButton(.miniaturizeButton)?.isHidden = true
        panel.standardWindowButton(.zoomButton)?.isHidden = true
        if let button = statusItem.button {
            let image = NSImage(systemSymbolName: "eraser.fill", accessibilityDescription: "DeskMop")
            image?.isTemplate = true
            button.image = image
            button.target = self
            button.action = #selector(click(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
        // The position survives command-drags, which is how the pack split is chosen.
        statusItem.autosaveName = "DeskMop"
        installMonitors()
    }

    func sync() {
        let tucked = model.staged && model.config.tuckBeforeIcon
        // A wide status item pushes every item to its left off the menu bar.
        // The window server closes the gap. 10000pt is enough for a full bar.
        statusItem.length = tucked ? 10_000 : NSStatusItem.squareLength
        statusItem.button?.contentTintColor = model.staged ? .controlAccentColor : nil
        let width: CGFloat = model.config.interfaceSize == .large ? 460 : 380
        panel.setContentSize(NSSize(width: width, height: 680))
    }

    func togglePanel(forceOpen: Bool = false) {
        if forceOpen || !panel.isVisible {
            openPanel()
        } else {
            panel.orderOut(nil)
        }
    }

    @objc private func click(_ sender: Any?) {
        guard let event = NSApp.currentEvent else {
            togglePanel()
            return
        }
        if event.type == .rightMouseUp || event.modifierFlags.contains(.control) {
            NSMenu.popUpContextMenu(menu(), with: event, for: statusItem.button ?? NSView())
            return
        }
        togglePanel()
    }

    @objc private func toggleStage(_ sender: Any?) {
        if model.staged {
            model.turnOff()
        } else {
            model.turnOn()
        }
    }

    @objc private func quit(_ sender: Any?) {
        NSApp.terminate(nil)
    }

    private func openPanel() {
        model.refreshSystem()
        let width = panel.frame.width
        let height = panel.frame.height
        let anchor = statusRect()
        var origin = NSPoint(
            x: (anchor?.midX ?? NSEvent.mouseLocation.x) - width / 2,
            y: (anchor?.minY ?? NSEvent.mouseLocation.y) - height - 6
        )
        if let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? NSScreen.main {
            let visible = screen.visibleFrame
            origin.x = min(max(origin.x, visible.minX + 8), visible.maxX - width - 8)
            if origin.y < visible.minY {
                origin.y = visible.minY + 8
            }
        }
        panel.setFrameOrigin(origin)
        NSApp.activate(ignoringOtherApps: true)
        panel.makeKeyAndOrderFront(nil)
    }

    private func menu() -> NSMenu {
        let menu = NSMenu()
        let toggle = NSMenuItem(
            title: model.staged ? "Turn Off" : "Turn On",
            action: #selector(toggleStage(_:)),
            keyEquivalent: ""
        )
        toggle.target = self
        let quit = NSMenuItem(title: "Quit", action: #selector(quit(_:)), keyEquivalent: "q")
        quit.target = self
        menu.addItem(toggle)
        menu.addItem(.separator())
        menu.addItem(quit)
        return menu
    }

    private func statusRect() -> NSRect? {
        guard let button = statusItem.button, let window = button.window else {
            return nil
        }
        return window.convertToScreen(button.convert(button.bounds, to: nil))
    }

    private func installMonitors() {
        let global = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            self?.closeIfClickIsOutside()
        }
        let local = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
            self?.closeIfClickIsOutside()
            return event
        }
        let keys = NSEvent.addLocalMonitorForEvents(matching: [.keyDown]) { [weak self] event in
            if event.keyCode == 53, self?.panel.isVisible == true {
                self?.panel.orderOut(nil)
                return nil
            }
            return event
        }
        monitors = [global, local, keys].compactMap { $0 }
    }

    private func closeIfClickIsOutside() {
        guard panel.isVisible else {
            return
        }
        let point = NSEvent.mouseLocation
        if let statusRect = statusRect(), statusRect.contains(point) {
            return
        }
        if panel.frame.contains(point) {
            return
        }
        if NSColorPanel.shared.isVisible, NSColorPanel.shared.frame.contains(point) {
            return
        }
        if panel.childWindows?.contains(where: { $0.frame.contains(point) }) == true {
            return
        }
        if NSApp.modalWindow != nil {
            return
        }
        panel.orderOut(nil)
    }
}
