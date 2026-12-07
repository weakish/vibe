public enum StageBackground: Equatable, Sendable {
    case desktop
    case color(String)
    case pictures(light: String?, dark: String?)
}

extension StageBackground: Codable {
    private enum Kind: String, Codable {
        case desktop
        case color
        case pictures
    }

    private enum Keys: String, CodingKey {
        case kind
        case hex
        case light
        case dark
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: Keys.self)
        switch self {
        case .desktop:
            try container.encode(Kind.desktop, forKey: .kind)
        case .color(let hex):
            try container.encode(Kind.color, forKey: .kind)
            try container.encode(hex, forKey: .hex)
        case .pictures(let light, let dark):
            try container.encode(Kind.pictures, forKey: .kind)
            try container.encodeIfPresent(light, forKey: .light)
            try container.encodeIfPresent(dark, forKey: .dark)
        }
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        switch try container.decodeIfPresent(Kind.self, forKey: .kind) ?? .desktop {
        case .desktop:
            self = .desktop
        case .color:
            self = .color(try container.decodeIfPresent(String.self, forKey: .hex) ?? "F5F5F7")
        case .pictures:
            self = .pictures(
                light: try container.decodeIfPresent(String.self, forKey: .light),
                dark: try container.decodeIfPresent(String.self, forKey: .dark)
            )
        }
    }
}

public enum ResolvedBackground: Equatable, Sendable {
    case desktop
    case color(RGB)
    case picture(String)
}

public enum BackgroundResolver {
    /// Picks the staged backdrop. A missing light or dark picture falls through
    /// to the other appearance. A missing color or both pictures keep the desktop.
    public static func resolve(_ background: StageBackground, isDark: Bool) -> ResolvedBackground {
        switch background {
        case .desktop:
            return .desktop
        case .color(let hex):
            guard let rgb = RGB.parse(hex) else {
                return .desktop
            }
            return .color(rgb)
        case .pictures(let light, let dark):
            let preferred = isDark ? [dark, light] : [light, dark]
            guard let chosen = preferred.compactMap({ $0 }).first(where: { !$0.isEmpty }) else {
                return .desktop
            }
            return .picture(chosen)
        }
    }
}
