import AppKit
import DeskMopCore

struct MenuBarItem: Identifiable, Equatable {
    var id: String
    var owner: String
    var windowID: UInt32
    var pid: Int32
    var displayID: CGDirectDisplayID
    /// CoreGraphics coordinates: origin at the top-left of the primary display, y down.
    var x: Double
    var y: Double
    var width: Double
    var height: Double
}

@MainActor
enum MenuBarCensus {
    static func items() -> [MenuBarItem] {
        let list = WindowList.entries(options: .optionOnScreenOnly)
        let status = Int(CGWindowLevelForKey(.statusWindow))
        let menu = Int(CGWindowLevelForKey(.mainMenuWindow))
        let ourPID = Int32(getpid())
        var raw: [MenuBarItem] = []
        for info in list {
            let layer = integer(info[kCGWindowLayer as String]) ?? 0
            guard layer == status || layer == menu else {
                continue
            }
            guard let bounds = cgRect(info[kCGWindowBounds as String]) else {
                continue
            }
            guard bounds.width >= 12, bounds.width <= 280, bounds.height >= 12, bounds.height <= 80 else {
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
            guard !owner.isEmpty, owner != "Window Server", owner != "Dock" else {
                continue
            }
            guard let windowID = uint32(info[kCGWindowNumber as String]) else {
                continue
            }
            guard let screen = menuBarScreen(containing: bounds),
                  let displayID = ScreenMatch.displayID(of: screen) else {
                continue
            }
            raw.append(MenuBarItem(
                id: "",
                owner: owner,
                windowID: windowID,
                pid: pid,
                displayID: displayID,
                x: Double(bounds.minX),
                y: Double(bounds.minY),
                width: Double(bounds.width),
                height: Double(bounds.height)
            ))
        }
        raw.sort { lhs, rhs in
            if lhs.x != rhs.x {
                return lhs.x < rhs.x
            }
            return lhs.windowID < rhs.windowID
        }
        var seen: [String: Int] = [:]
        return raw.map { item in
            let index = seen[item.owner, default: 0]
            seen[item.owner] = index + 1
            var copy = item
            copy.id = "\(item.owner)#\(Int(item.width.rounded()))#\(index)"
            return copy
        }
    }

    private static func menuBarScreen(containing bounds: CGRect) -> NSScreen? {
        let primary = ScreenMatch.primaryHeight
        let centerY = Double(bounds.midY)
        let centerX = Double(bounds.midX)
        return NSScreen.screens.first { screen in
            let top = primary - Double(screen.frame.maxY)
            let bar = max(24, Double(screen.frame.maxY - screen.visibleFrame.maxY))
            let x = Double(screen.frame.minX)
            return centerY >= top - 4
                && centerY <= top + bar + 8
                && centerX >= x
                && centerX <= x + Double(screen.frame.width)
        }
    }
}
