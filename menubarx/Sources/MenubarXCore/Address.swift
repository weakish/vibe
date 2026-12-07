import Foundation

public enum Destination: Equatable, Sendable {
    case launcher
    case url(URL)
    case search(URL)
}

public func percentQuery(_ text: String) -> String {
    var allowed = CharacterSet.urlQueryAllowed
    allowed.remove(charactersIn: "&+=")
    return text.addingPercentEncoding(withAllowedCharacters: allowed) ?? text
}

public func searchURL(engine: SearchEngine, query: String) -> URL {
    let encoded = percentQuery(query)
    let raw: String
    switch engine {
    case .google:
        raw = "https://www.google.com/search?q=\(encoded)"
    case .duckDuckGo:
        raw = "https://duckduckgo.com/?q=\(encoded)"
    case .bing:
        raw = "https://www.bing.com/search?q=\(encoded)"
    }
    return mustURL(raw)
}

public func destination(for rawInput: String, engine: SearchEngine, home: URL) -> Destination {
    let raw = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
    if raw.isEmpty {
        return .launcher
    }
    if raw == "~" || raw.hasPrefix("~/") {
        return .url(URL(fileURLWithPath: expandTilde(raw, home: home)))
    }
    if raw.hasPrefix("/") {
        return .url(URL(fileURLWithPath: raw))
    }
    if let url = URL(string: raw), let scheme = url.scheme?.lowercased(), ["http", "https", "file"].contains(scheme) {
        if scheme == "file" || url.host != nil {
            return .url(url)
        }
    }
    let lowered = raw.lowercased()
    if isLoopbackAddress(lowered), let url = URL(string: "http://\(raw)") {
        return .url(url)
    }
    if looksLikeHost(raw) {
        let scheme = isIPv4(hostPortion(raw)) ? "http" : "https"
        if let url = URL(string: "\(scheme)://\(raw)") {
            return .url(url)
        }
    }
    return .search(searchURL(engine: engine, query: raw))
}

public func bookmarkKey(_ raw: String) -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parts = URLComponents(string: trimmed), parts.host != nil,
          let host = parts.percentEncodedHost?.lowercased() else {
        return trimmed
    }
    var path = parts.percentEncodedPath
    if path.hasSuffix("/") {
        path.removeLast()
    }
    let scheme = (parts.scheme ?? "https").lowercased()
    let authority = parts.port.map { "\(host):\($0)" } ?? host
    if let query = parts.percentEncodedQuery, !query.isEmpty {
        return "\(scheme)://\(authority)\(path)?\(query)"
    }
    return "\(scheme)://\(authority)\(path)"
}

public func faviconCandidates(page: URL, hint: String?) -> [URL] {
    var urls: [URL] = []
    if let trimmed = hint?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
        if let absolute = URL(string: trimmed), absolute.scheme == "http" || absolute.scheme == "https" {
            urls.append(absolute)
        } else if let resolved = URL(string: trimmed, relativeTo: page)?.absoluteURL,
                  resolved.scheme == "http" || resolved.scheme == "https" {
            urls.append(resolved)
        }
    }
    if let origin = page.host, let scheme = page.scheme, scheme == "http" || scheme == "https" {
        var parts = URLComponents()
        parts.scheme = scheme
        parts.host = origin
        parts.port = page.port
        parts.path = "/favicon.ico"
        if let icon = parts.url {
            urls.append(icon)
        }
    }
    var seen: Set<String> = []
    return urls.filter { seen.insert($0.absoluteString).inserted }
}

public func downloadURL(directory: URL, suggested: String, exists: (URL) -> Bool) -> URL {
    let baseName = sanitizedDownloadName(suggested)
    let stem = (baseName as NSString).deletingPathExtension
    let ext = (baseName as NSString).pathExtension
    var attempt = baseName
    var index = 2
    while exists(directory.appendingPathComponent(attempt)) {
        if ext.isEmpty {
            attempt = "\(stem) \(index)"
        } else {
            attempt = "\(stem) \(index).\(ext)"
        }
        index += 1
    }
    return directory.appendingPathComponent(attempt)
}

public struct Box: Equatable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    public func contains(_ px: Double, _ py: Double) -> Bool {
        px >= x && px < x + width && py >= y && py < y + height
    }
}

public func frameIntersectsAnyScreen(_ frame: Box, screens: [Box]) -> Bool {
    guard frame.width > 0, frame.height > 0 else { return false }
    return screens.contains { screen in
        frame.x < screen.x + screen.width
            && frame.x + frame.width > screen.x
            && frame.y < screen.y + screen.height
            && frame.y + frame.height > screen.y
    }
}

/// Where a panel should hang when it opens from a status item.
///
/// Bartender, Ice, and Hidden Bar park a hidden item off every display,
/// often at a large negative x. That button frame is not where the user
/// clicked. Compatibility mode uses the pointer in that case. An item that
/// still intersects a display, including one moved into an on-screen
/// manager bar, stays anchored to the button.
public func panelAnchor(button: Box, pointer: Box, screens: [Box], bartenderCompatibility: Bool) -> Box {
    guard bartenderCompatibility, !frameIntersectsAnyScreen(button, screens: screens) else {
        return button
    }
    return pointer
}

public func placedPanel(button: Box, size: (width: Double, height: Double), visible: Box, gap: Double = 4) -> Box {
    let width = min(max(240, size.width), max(240, visible.width - 16))
    let height = min(max(200, size.height), max(200, visible.height - 16))
    var x = button.x + button.width / 2 - width / 2
    let minX = visible.x + 8
    let maxX = visible.x + visible.width - width - 8
    if maxX >= minX {
        x = min(max(x, minX), maxX)
    } else {
        x = visible.x
    }
    var y = button.y - gap - height
    if y < visible.y + 8 {
        y = visible.y + 8
    }
    return Box(x: x, y: y, width: width, height: height)
}

public enum StartTarget: Equatable, Sendable {
    case launcher
    case url(String)
}

public func startTarget(settings: Settings, home: URL = URL(fileURLWithPath: "/")) -> StartTarget {
    let raw = settings.homepageURL.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !raw.isEmpty else { return .launcher }
    switch destination(for: raw, engine: settings.searchEngine, home: home) {
    case .launcher:
        return .launcher
    case .url(let url), .search(let url):
        return .url(url.absoluteString)
    }
}

public enum StatusGlyph: Equatable, Sendable {
    case symbol(String)
    case text(String)
    case letter(String)
}

public func statusGlyph(iconText: String?, title: String, address: String) -> StatusGlyph {
    if let iconText {
        let trimmed = iconText.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("sf:") {
            let name = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespacesAndNewlines)
            if !name.isEmpty, !name.contains(where: \.isWhitespace) {
                return .symbol(name)
            }
        } else if !trimmed.isEmpty {
            return .text(trimmed)
        }
    }
    return .letter(statusLetter(title: title, address: address))
}

private func expandTilde(_ raw: String, home: URL) -> String {
    if raw == "~" {
        return home.path
    }
    if raw.hasPrefix("~/") {
        return home.appendingPathComponent(String(raw.dropFirst(2))).path
    }
    return raw
}

private func hostPortion(_ raw: String) -> String {
    let head = String(raw.prefix { !"/?#".contains($0) })
    if let colon = head.lastIndex(of: ":"), head[head.index(after: colon)...].allSatisfy(\.isNumber) {
        return String(head[..<colon])
    }
    return head
}

private func isLoopbackAddress(_ lowered: String) -> Bool {
    guard !lowered.contains(where: \.isWhitespace) else { return false }
    for prefix in ["localhost", "127.0.0.1", "[::1]"] where lowered.hasPrefix(prefix) {
        let rest = lowered.dropFirst(prefix.count)
        guard let next = rest.first else { return true }
        return next == ":" || next == "/" || next == "?" || next == "#"
    }
    return false
}

private func looksLikeHost(_ raw: String) -> Bool {
    if raw.contains(where: \.isWhitespace) || raw.hasPrefix(".") || !raw.contains(".") {
        return false
    }
    let host = hostPortion(raw)
    if isIPv4(host) {
        return true
    }
    let labels = host.split(separator: ".")
    guard labels.count >= 2, let tld = labels.last, tld.count >= 2 else { return false }
    return labels.allSatisfy { label in
        !label.isEmpty && label.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" }
    }
}

private func isIPv4(_ host: String) -> Bool {
    let parts = host.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 4 else { return false }
    return parts.allSatisfy { part in
        guard let value = Int(part) else { return false }
        return (0...255).contains(value)
    }
}

private func sanitizedDownloadName(_ suggested: String) -> String {
    let last = (suggested as NSString).lastPathComponent
    let cleaned = last.unicodeScalars.map { scalar -> Character in
        if scalar == "/" || scalar == "\0" || CharacterSet.newlines.contains(scalar) {
            return "_"
        }
        return Character(scalar)
    }
    let name = String(cleaned).trimmingCharacters(in: .whitespacesAndNewlines)
    if name.isEmpty || name == "." || name == ".." {
        return "download"
    }
    return name
}

private func statusLetter(title: String, address: String) -> String {
    let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    if let first = trimmedTitle.first,
       trimmedTitle.compare("MenubarX", options: .caseInsensitive) != .orderedSame {
        return String(first).uppercased()
    }
    if let host = URL(string: address)?.host, let first = host.first {
        return String(first).uppercased()
    }
    return "M"
}

private func mustURL(_ string: String) -> URL {
    guard let url = URL(string: string) else {
        preconditionFailure("bad url \(string)")
    }
    return url
}
