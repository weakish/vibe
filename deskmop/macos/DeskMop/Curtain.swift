import AppKit
import DeskMopCore

struct CurtainPaint {
    var color: RGB?
    var image: NSImage?
    var imageRect: DeskRect?
}

@MainActor
enum CurtainPainter {
    static func resolvedIsDark() -> Bool {
        NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    }

    static func paint(config: StageConfig, screen: NSScreen, viewFrame: NSRect) -> CurtainPaint {
        let resolved = BackgroundResolver.resolve(config.background, isDark: resolvedIsDark())
        switch resolved {
        case .color(let rgb):
            return CurtainPaint(color: rgb, image: nil, imageRect: nil)
        case .picture(let path):
            if let image = NSImage(contentsOfFile: path) {
                return CurtainPaint(color: nil, image: image, imageRect: drawRect(image, screen: screen, viewFrame: viewFrame))
            }
            return CurtainPaint(color: RGB(r: 0.96, g: 0.96, b: 0.97), image: nil, imageRect: nil)
        case .desktop:
            if let url = NSWorkspace.shared.desktopImageURL(for: screen),
               let image = NSImage(contentsOf: url) {
                return CurtainPaint(color: nil, image: image, imageRect: drawRect(image, screen: screen, viewFrame: viewFrame))
            }
            return CurtainPaint(color: RGB(r: 0.96, g: 0.96, b: 0.97), image: nil, imageRect: nil)
        }
    }

    private static func drawRect(_ image: NSImage, screen: NSScreen, viewFrame: NSRect) -> DeskRect {
        let canvas = DeskRect(
            x: 0,
            y: 0,
            width: Double(screen.frame.width),
            height: Double(screen.frame.height)
        )
        let strip = DeskRect(
            x: Double(viewFrame.minX - screen.frame.minX),
            y: Double(viewFrame.minY - screen.frame.minY),
            width: Double(viewFrame.width),
            height: Double(viewFrame.height)
        )
        return AspectFill.drawRect(
            imageWidth: Double(image.size.width),
            imageHeight: Double(image.size.height),
            canvas: canvas,
            strip: strip
        )
    }
}

/// Covers the desktop icon layer. Clicks focus the Finder instead of the hidden icons.
final class DesktopCurtain: CurtainWindow {
    override func mouseDown(with event: NSEvent) {
        guard let finder = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder").first else {
            return
        }
        finder.activate(options: [.activateAllWindows])
    }
}

class CurtainWindow: NSWindow {
    let fill = FillView()

    init(frame: NSRect, level: NSWindow.Level, ignoresMouse: Bool) {
        super.init(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
        self.level = level
        collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
        isOpaque = true
        hasShadow = false
        backgroundColor = .clear
        ignoresMouseEvents = ignoresMouse
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        canHide = false
        contentView = fill
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    func apply(_ paint: CurtainPaint) {
        fill.color = paint.color
        fill.image = paint.image
        fill.imageRect = paint.imageRect
        fill.needsDisplay = true
    }
}

final class FillView: NSView {
    var color: RGB?
    var image: NSImage?
    var imageRect: DeskRect?

    override var isOpaque: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        if let color {
            NSColor(srgbRed: color.r, green: color.g, blue: color.b, alpha: 1).setFill()
            bounds.fill()
            return
        }
        NSColor(srgbRed: 0.96, green: 0.96, blue: 0.97, alpha: 1).setFill()
        bounds.fill()
        guard let image, let imageRect else {
            return
        }
        NSBezierPath(rect: bounds).setClip()
        image.draw(
            in: NSRect(x: imageRect.x, y: imageRect.y, width: imageRect.width, height: imageRect.height),
            from: .zero,
            operation: .sourceOver,
            fraction: 1,
            respectFlipped: false,
            hints: nil
        )
    }
}

@MainActor
final class CurtainController {
    private var desktops: [DesktopCurtain] = []
    private var menuBars: [CurtainWindow] = []
    private var itemCovers: [CurtainWindow] = []

    func hideAll() {
        hideDesktop()
        hideMenuBar()
        hideItemCovers()
    }

    func hideDesktop() {
        close(&desktops)
    }

    func hideMenuBar() {
        close(&menuBars)
    }

    func hideItemCovers() {
        close(&itemCovers)
    }

    func showDesktop(config: StageConfig) {
        let screens = NSScreen.screens
        if desktops.count != screens.count {
            close(&desktops)
            desktops = screens.map { screen in
                DesktopCurtain(frame: screen.frame, level: Self.desktopLevel, ignoresMouse: false)
            }
        }
        for (screen, window) in zip(screens, desktops) {
            window.setFrame(screen.frame, display: true)
            window.apply(CurtainPainter.paint(config: config, screen: screen, viewFrame: screen.frame))
            window.orderFrontRegardless()
        }
    }

    func showMenuBar(config: StageConfig) {
        let frames = NSScreen.screens.compactMap { menuBarFrame($0) }
        if menuBars.count != frames.count {
            close(&menuBars)
            menuBars = frames.map { frame in
                // Above the menu bar and status items. Mouse events pass through
                // so the DeskMop icon still receives the click that turns the stage off.
                CurtainWindow(frame: frame, level: Self.menuCoverLevel, ignoresMouse: true)
            }
        }
        for (frame, window) in zip(frames, menuBars) {
            window.setFrame(frame, display: true)
            guard let screen = ScreenMatch.containing(frame) ?? NSScreen.screens.first else {
                continue
            }
            window.apply(CurtainPainter.paint(config: config, screen: screen, viewFrame: frame))
            window.orderFrontRegardless()
        }
    }

    func showItemCovers(_ items: [MenuBarItem], config: StageConfig) {
        let frames = items.map { item in
            ScreenMatch.cg(ScreenMatch.appKit(fromCoreGraphics: DeskRect(
                x: item.x, y: item.y, width: item.width, height: item.height
            )))
        }
        if itemCovers.count != frames.count {
            close(&itemCovers)
            itemCovers = frames.map { frame in
                CurtainWindow(frame: frame, level: Self.menuCoverLevel, ignoresMouse: true)
            }
        }
        for (frame, window) in zip(frames, itemCovers) {
            window.setFrame(frame, display: true)
            guard let screen = ScreenMatch.containing(frame) ?? NSScreen.screens.first else {
                continue
            }
            window.apply(CurtainPainter.paint(config: config, screen: screen, viewFrame: frame))
            window.orderFrontRegardless()
        }
    }

    private func menuBarFrame(_ screen: NSScreen) -> NSRect? {
        let height = screen.frame.maxY - screen.visibleFrame.maxY
        guard height > 1 else {
            return nil
        }
        return NSRect(x: screen.frame.minX, y: screen.visibleFrame.maxY, width: screen.frame.width, height: height)
    }

    private func close<Window: NSWindow>(_ windows: inout [Window]) {
        for window in windows {
            window.orderOut(nil)
        }
        windows.removeAll()
    }

    private static var desktopLevel: NSWindow.Level {
        NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopIconWindow)) + 1)
    }

    private static var menuCoverLevel: NSWindow.Level {
        let menu = Int(CGWindowLevelForKey(.mainMenuWindow))
        let status = Int(CGWindowLevelForKey(.statusWindow))
        return NSWindow.Level(rawValue: max(menu, status) + 2)
    }
}
