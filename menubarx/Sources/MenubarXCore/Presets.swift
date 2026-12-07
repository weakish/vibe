import Foundation

public enum SearchEngine: String, Codable, CaseIterable, Sendable {
    case google
    case duckDuckGo
    case bing

    public var title: String {
        switch self {
        case .google: "Google"
        case .duckDuckGo: "DuckDuckGo"
        case .bing: "Bing"
        }
    }
}

public enum Appearance: String, Codable, CaseIterable, Sendable {
    case system
    case light
    case dark

    public var title: String {
        switch self {
        case .system: "System"
        case .light: "Light"
        case .dark: "Dark"
        }
    }
}

public enum UserAgentPreset: String, Codable, CaseIterable, Sendable {
    case safariMac
    case safariIPhone
    case safariIPad
    case chromeMac
    case chromeAndroid
    case edgeMac
    case firefoxMac
    case kindle
    case custom

    public var title: String {
        switch self {
        case .safariMac: "Safari (Mac)"
        case .safariIPhone: "Safari (iPhone)"
        case .safariIPad: "Safari (iPad)"
        case .chromeMac: "Chrome (Mac)"
        case .chromeAndroid: "Chrome (Android)"
        case .edgeMac: "Edge (Mac)"
        case .firefoxMac: "Firefox (Mac)"
        case .kindle: "Kindle"
        case .custom: "Custom"
        }
    }

    public var builtIn: String {
        switch self {
        case .safariMac:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15"
        case .safariIPhone:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1"
        case .safariIPad:
            "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1"
        case .chromeMac:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
        case .chromeAndroid:
            "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36"
        case .edgeMac:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0"
        case .firefoxMac:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:161.0) Gecko/20100101 Firefox/161.0"
        case .kindle:
            "Mozilla/5.0 (X11; U; Linux armv7l like Android; en-us) AppleWebKit/531.2+ (KHTML, like Gecko) Version/5.0 Safari/533.2+ Kindle/3.0+"
        case .custom:
            ""
        }
    }
}

public func userAgentHeader(preset: UserAgentPreset, custom: String) -> String {
    if preset == .custom {
        let trimmed = custom.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            return trimmed
        }
        return UserAgentPreset.safariMac.builtIn
    }
    return preset.builtIn
}

public enum SizePreset: String, Codable, CaseIterable, Sendable {
    case iPhoneSE
    case iPhone
    case iPhoneProMax
    case android
    case iPad
    case kindle
    case desktop
    case custom

    public var title: String {
        switch self {
        case .iPhoneSE: "iPhone SE"
        case .iPhone: "iPhone"
        case .iPhoneProMax: "iPhone Pro Max"
        case .android: "Android"
        case .iPad: "iPad"
        case .kindle: "Kindle"
        case .desktop: "Desktop"
        case .custom: "Custom"
        }
    }

    public var builtIn: (width: Double, height: Double)? {
        switch self {
        case .iPhoneSE: (375, 667)
        case .iPhone: (390, 844)
        case .iPhoneProMax: (430, 932)
        case .android: (412, 915)
        case .iPad: (768, 1024)
        case .kindle: (600, 800)
        case .desktop: (1024, 768)
        case .custom: nil
        }
    }
}

public struct SizeChoice: Codable, Equatable, Sendable {
    public var preset: SizePreset
    public var customWidth: Double
    public var customHeight: Double

    public init(preset: SizePreset, customWidth: Double = 390, customHeight: Double = 700) {
        self.preset = preset
        self.customWidth = customWidth
        self.customHeight = customHeight
    }

    public func dimensions() -> (width: Double, height: Double) {
        if let builtIn = preset.builtIn {
            return builtIn
        }
        return (max(240, customWidth), max(200, customHeight))
    }
}

public func userAgent(matching size: SizePreset) -> UserAgentPreset? {
    switch size {
    case .iPhoneSE, .iPhone, .iPhoneProMax:
        .safariIPhone
    case .iPad:
        .safariIPad
    case .android:
        .chromeAndroid
    case .kindle:
        .kindle
    case .desktop:
        .safariMac
    case .custom:
        nil
    }
}

public func clampedRefresh(_ seconds: Int?) -> Int? {
    guard let seconds, seconds > 0 else { return nil }
    return min(seconds, 30 * 60)
}

public func steppedZoom(_ zoom: Double, delta: Double) -> Double {
    let next = (zoom + delta) * 100
    let tenths = (next / 10).rounded() * 10
    return min(300, max(50, tenths)) / 100
}

public enum ProxyKind: String, Codable, CaseIterable, Sendable {
    case off
    case http
    case socks5

    public var title: String {
        switch self {
        case .off: "Off"
        case .http: "HTTP"
        case .socks5: "SOCKS5"
        }
    }
}

public struct ProxySettings: Codable, Equatable, Sendable {
    public var kind: ProxyKind
    public var host: String
    public var port: Int
    public var username: String
    public var password: String

    public init(kind: ProxyKind = .off, host: String = "", port: Int = 8080, username: String = "", password: String = "") {
        self.kind = kind
        self.host = host
        self.port = port
        self.username = username
        self.password = password
    }

    public func validated() -> ValidProxy? {
        guard kind == .http || kind == .socks5 else { return nil }
        let trimmed = host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, port >= 1, port <= 65535 else { return nil }
        return ValidProxy(kind: kind, host: trimmed, port: port, username: username, password: password)
    }
}

public struct ValidProxy: Equatable, Sendable {
    public var kind: ProxyKind
    public var host: String
    public var port: Int
    public var username: String
    public var password: String
}

public enum AdBlock {
    public static let hosts: [String] = [
        "doubleclick.net",
        "googlesyndication.com",
        "googleadservices.com",
        "googletagservices.com",
        "adservice.google.com",
        "amazon-adsystem.com",
        "scorecardresearch.com",
        "adnxs.com",
        "adsrvr.org",
        "outbrain.com",
        "taboola.com",
        "criteo.com",
        "criteo.net",
        "moatads.com",
        "rubiconproject.com",
        "pubmatic.com",
        "openx.net",
        "casalemedia.com",
        "2mdn.net",
        "serving-sys.com",
        "adsafeprotected.com",
    ]

    public static func ruleListJSON() -> String {
        let rules = hosts.map { host -> [String: Any] in
            [
                "trigger": [
                    "url-filter": hostPattern(host),
                    "url-filter-is-case-sensitive": false,
                    "load-type": ["third-party"],
                ],
                "action": ["type": "block"],
            ]
        }
        let data = try? JSONSerialization.data(withJSONObject: rules, options: [.sortedKeys])
        return data.flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
    }

    public static func hostPattern(_ host: String) -> String {
        let escaped = host.replacingOccurrences(of: ".", with: "\\.")
        return "^https?://([^/?#]+\\.)?\(escaped)([:/?#]|$)"
    }
}
