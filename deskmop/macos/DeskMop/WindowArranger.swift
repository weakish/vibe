import AppKit
import ApplicationServices
import Darwin
import DeskMopCore

struct ListedWindow: Identifiable, Equatable {
    var id: UInt32 { windowID }
    var windowID: UInt32
    var pid: Int32
    var owner: String
    var title: String
    /// AppKit coordinates, origin bottom-left, y up.
    var frame: DeskRect
}

@MainActor
enum WindowArranger {
    static func isTrusted() -> Bool {
        AXIsProcessTrusted()
    }

    static func prompt() {
        let options = [kAXTrustedCheckOptionPrompt as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
    }

    static func list() -> [ListedWindow] {
        let infoList = WindowList.entries(options: [.optionOnScreenOnly, .excludeDesktopElements])
        let ourPID = Int32(getpid())
        var windows: [ListedWindow] = []
        for info in infoList {
            let layer = integer(info[kCGWindowLayer as String]) ?? 0
            guard layer == 0 else {
                continue
            }
            let alpha = (info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1
            guard alpha > 0.05 else {
                continue
            }
            guard let pid = int32(info[kCGWindowOwnerPID as String]), pid != ourPID else {
                continue
            }
            let owner = info[kCGWindowOwnerName as String] as? String ?? ""
            guard !owner.isEmpty,
                  owner != "Window Server",
                  owner != "Dock",
                  owner != "Control Center" else {
                continue
            }
            guard let bounds = cgRect(info[kCGWindowBounds as String]),
                  bounds.width >= 80,
                  bounds.height >= 40,
                  let windowID = uint32(info[kCGWindowNumber as String]) else {
                continue
            }
            let title = (info[kCGWindowName as String] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let cg = DeskRect(
                x: Double(bounds.minX),
                y: Double(bounds.minY),
                width: Double(bounds.width),
                height: Double(bounds.height)
            )
            windows.append(ListedWindow(
                windowID: windowID,
                pid: pid,
                owner: owner,
                title: title.isEmpty ? owner : title,
                frame: ScreenMatch.appKit(fromCoreGraphics: cg)
            ))
            if windows.count == 40 {
                break
            }
        }
        return windows
    }

    static func place(_ window: ListedWindow, slot: WindowSlot, saveBaseline: (SavedWindow) throws -> Void) throws {
        guard isTrusted() else {
            throw StageError.accessibility
        }
        guard let element = AXWindows.element(pid: window.pid, windowID: window.windowID) else {
            throw StageError.windowMissing
        }
        let wasMinimized = AXWindows.isMinimized(element)
        let frame = try AXWindows.frame(of: element)
        try saveBaseline(SavedWindow(
            windowID: window.windowID,
            pid: window.pid,
            title: window.title,
            owner: window.owner,
            frame: frame,
            wasMinimized: wasMinimized,
            weMinimized: slot == .hide
        ))
        if slot == .hide {
            try AXWindows.setMinimized(true, element: element)
            return
        }
        guard let screen = ScreenMatch.containing(ScreenMatch.cg(frame)) ?? ScreenMatch.primary else {
            throw StageError.noDisplay
        }
        if wasMinimized {
            try AXWindows.setMinimized(false, element: element)
        }
        let target = WindowSlots.frame(
            for: slot,
            visible: ScreenMatch.desk(screen.visibleFrame),
            screen: ScreenMatch.desk(screen.frame)
        )
        try AXWindows.setFrame(element, appKit: target)
    }

    static func restore(_ saved: SavedWindow) throws {
        guard isTrusted() else {
            throw StageError.accessibility
        }
        guard let element = AXWindows.element(pid: saved.pid, windowID: saved.windowID) else {
            throw StageError.windowMissing
        }
        if AXWindows.isMinimized(element) {
            try AXWindows.setMinimized(false, element: element)
        }
        try AXWindows.setFrame(element, appKit: saved.frame)
        if saved.wasMinimized {
            try AXWindows.setMinimized(true, element: element)
        }
    }
}

@MainActor
enum AXWindows {
    static func element(pid: pid_t, windowID: CGWindowID) -> AXUIElement? {
        element(pid: pid) { candidate in
            var id = CGWindowID(0)
            guard let lookup = windowIDLookup else {
                return false
            }
            return lookup(candidate, &id) == .success && id == windowID
        }
    }

    /// Moves a menu-bar item in CoreGraphics coordinates. Returns false when the item will not move.
    static func moveToCoreGraphics(pid: pid_t, windowID: CGWindowID, x: Double, y: Double) -> Bool {
        guard let element = element(pid: pid, windowID: windowID) else {
            return false
        }
        var point = CGPoint(x: x, y: y)
        guard let value = AXValueCreate(.cgPoint, &point) else {
            return false
        }
        return AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, value) == .success
    }

    static func isMinimized(_ element: AXUIElement) -> Bool {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXMinimizedAttribute as CFString, &value) == .success else {
            return false
        }
        return (value as? Bool) ?? false
    }

    static func setMinimized(_ minimized: Bool, element: AXUIElement) throws {
        let value: CFBoolean = minimized ? kCFBooleanTrue : kCFBooleanFalse
        let error = AXUIElementSetAttributeValue(element, kAXMinimizedAttribute as CFString, value)
        guard error == .success else {
            throw StageError.ax(error)
        }
    }

    static func setFrame(_ element: AXUIElement, appKit: DeskRect) throws {
        let cg = ScreenCoordinates.flipY(rect: appKit, primaryHeight: ScreenMatch.primaryHeight)
        var size = CGSize(width: cg.width, height: cg.height)
        var point = CGPoint(x: cg.x, y: cg.y)
        guard let sizeValue = AXValueCreate(.cgSize, &size),
              let pointValue = AXValueCreate(.cgPoint, &point) else {
            throw StageError.windowMissing
        }
        _ = AXUIElementSetAttributeValue(element, kAXSizeAttribute as CFString, sizeValue)
        let moved = AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, pointValue)
        let sized = AXUIElementSetAttributeValue(element, kAXSizeAttribute as CFString, sizeValue)
        for error in [moved, sized] where error != .success {
            throw StageError.ax(error)
        }
    }

    static func frame(of element: AXUIElement) throws -> DeskRect {
        var point = CGPoint.zero
        var size = CGSize.zero
        let position = try value(kAXPositionAttribute, of: element)
        let dimensions = try value(kAXSizeAttribute, of: element)
        guard AXValueGetValue(position, .cgPoint, &point),
              AXValueGetValue(dimensions, .cgSize, &size) else {
            throw StageError.ax(.illegalArgument)
        }
        return ScreenMatch.appKit(fromCoreGraphics: ScreenMatch.desk(CGRect(origin: point, size: size)))
    }

    private static func element(pid: pid_t, where matches: (AXUIElement) -> Bool) -> AXUIElement? {
        let app = AXUIElementCreateApplication(pid)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success,
              let windows = value as? [AXUIElement] else {
            return nil
        }
        return windows.first(where: matches)
    }

    private static func value(_ attribute: String, of element: AXUIElement) throws -> AXValue {
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        guard error == .success else {
            throw StageError.ax(error)
        }
        guard let value, CFGetTypeID(value) == AXValueGetTypeID() else {
            throw StageError.ax(.illegalArgument)
        }
        return value as! AXValue
    }

    private static let windowIDLookup: (@convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError)? = {
        let path = "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"
        guard let handle = dlopen(path, RTLD_LAZY),
              let symbol = dlsym(handle, "_AXUIElementGetWindow") else {
            return nil
        }
        return unsafeBitCast(
            symbol,
            to: (@convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError).self
        )
    }()
}
