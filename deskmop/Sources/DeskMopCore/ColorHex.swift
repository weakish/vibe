import Foundation

public struct RGB: Equatable, Sendable, Codable {
    public var r: Double
    public var g: Double
    public var b: Double

    public init(r: Double, g: Double, b: Double) {
        self.r = r
        self.g = g
        self.b = b
    }

    /// Accepts `#RGB`, `#RRGGBB`, and `#RRGGBBAA` (alpha ignored), with or without `#`.
    public static func parse(_ text: String) -> RGB? {
        var hex = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if hex.hasPrefix("#") {
            hex.removeFirst()
        }
        if hex.count == 3 {
            hex = hex.map { "\($0)\($0)" }.joined()
        } else if hex.count == 8 {
            guard UInt32(hex, radix: 16) != nil else {
                return nil
            }
            hex = String(hex.prefix(6))
        }
        guard hex.count == 6, let value = UInt32(hex, radix: 16) else {
            return nil
        }
        return RGB(
            r: Double((value >> 16) & 0xFF) / 255,
            g: Double((value >> 8) & 0xFF) / 255,
            b: Double(value & 0xFF) / 255
        )
    }

    public var hex: String {
        String(format: "%02X%02X%02X", Self.byte(r), Self.byte(g), Self.byte(b))
    }

    private static func byte(_ channel: Double) -> Int {
        Int((min(max(channel, 0), 1) * 255).rounded())
    }
}
