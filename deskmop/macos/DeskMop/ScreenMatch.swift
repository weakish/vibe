import AppKit
import ColorSync
import DeskMopCore

@MainActor
enum ScreenMatch {
    static func displayID(of screen: NSScreen) -> CGDirectDisplayID? {
        screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID
    }

    static func identity(of screen: NSScreen) -> (vendor: UInt32, model: UInt32, serial: UInt32)? {
        guard let id = displayID(of: screen) else {
            return nil
        }
        return (
            CGDisplayVendorNumber(id),
            CGDisplayModelNumber(id),
            CGDisplaySerialNumber(id)
        )
    }

    static func uuid(of screen: NSScreen) -> String? {
        guard let id = displayID(of: screen),
              let uuid = CGDisplayCreateUUIDFromDisplayID(id)?.takeRetainedValue() else {
            return nil
        }
        return CFUUIDCreateString(nil, uuid) as String
    }

    static func screen(vendor: UInt32, model: UInt32, serial: UInt32, frame: DeskRect, displayUUID: String?) -> NSScreen? {
        if let displayUUID {
            return NSScreen.screens.first { uuid(of: $0) == displayUUID }
        }
        // Older journals recorded only the hardware identifiers and frame.
        let candidates = NSScreen.screens.filter { screen in
            guard let id = identity(of: screen) else {
                return false
            }
            return id.vendor == vendor && id.model == model && id.serial == serial
        }
        if serial != 0, candidates.count == 1 {
            return candidates.first
        }
        let atOrigin = candidates.filter { Double($0.frame.minX) == frame.x && Double($0.frame.minY) == frame.y }
        return atOrigin.count == 1 ? atOrigin.first : nil
    }

    static func desk(_ rect: CGRect) -> DeskRect {
        DeskRect(
            x: Double(rect.origin.x),
            y: Double(rect.origin.y),
            width: Double(rect.size.width),
            height: Double(rect.size.height)
        )
    }

    static func cg(_ rect: DeskRect) -> CGRect {
        CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height)
    }

    /// Height of the display whose AppKit origin is (0, 0). CoreGraphics y=0 is that display's top.
    static var primaryHeight: Double {
        Double(primary?.frame.height ?? 0)
    }

    static var primary: NSScreen? {
        NSScreen.screens.first
    }

    static func containing(_ rect: CGRect) -> NSScreen? {
        let center = CGPoint(x: rect.midX, y: rect.midY)
        return NSScreen.screens.first { $0.frame.contains(center) }
    }

    static func appKit(fromCoreGraphics rect: DeskRect) -> DeskRect {
        ScreenCoordinates.flipY(rect: rect, primaryHeight: primaryHeight)
    }

}

func integer(_ any: Any?) -> Int? {
    if let number = any as? NSNumber {
        return number.intValue
    }
    if let number = any as? Int {
        return number
    }
    return nil
}

func boolean(_ any: Any?) -> Bool? {
    if let number = any as? NSNumber {
        return number.boolValue
    }
    if let number = any as? Bool {
        return number
    }
    return nil
}

func uint32(_ any: Any?) -> UInt32? {
    if let number = any as? UInt32 {
        return number
    }
    if let number = any as? Int {
        return UInt32(exactly: number)
    }
    if let number = any as? NSNumber {
        return number.uint32Value
    }
    return nil
}

enum WindowList {
    static func entries(options: CGWindowListOption) -> [[String: Any]] {
        guard let array = CGWindowListCopyWindowInfo(options, kCGNullWindowID) else {
            return []
        }
        var result: [[String: Any]] = []
        for case let item as NSDictionary in array as NSArray {
            var dict: [String: Any] = [:]
            for (key, value) in item {
                guard let key = key as? String else {
                    continue
                }
                dict[key] = value
            }
            result.append(dict)
        }
        return result
    }
}

func int32(_ any: Any?) -> Int32? {
    if let number = any as? Int32 {
        return number
    }
    if let number = any as? Int {
        return Int32(exactly: number)
    }
    if let number = any as? NSNumber {
        return number.int32Value
    }
    return nil
}

func cgRect(_ value: Any?) -> CGRect? {
    guard let dict = value as? NSDictionary,
          let x = (dict["X"] as? NSNumber)?.doubleValue,
          let y = (dict["Y"] as? NSNumber)?.doubleValue,
          let width = (dict["Width"] as? NSNumber)?.doubleValue,
          let height = (dict["Height"] as? NSNumber)?.doubleValue else {
        return nil
    }
    return CGRect(x: x, y: y, width: width, height: height)
}
