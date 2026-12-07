import Foundation

public func normalizePath(_ path: String) -> String {
    let absolute = path.hasPrefix("/")
    var parts: [String] = []
    for part in path.split(separator: "/", omittingEmptySubsequences: true) {
        if part == "." { continue }
        if part == ".." {
            if !parts.isEmpty { parts.removeLast() }
            continue
        }
        parts.append(String(part))
    }
    guard absolute else { return parts.joined(separator: "/") }
    if parts.isEmpty { return "/" }
    return "/" + parts.joined(separator: "/")
}

public func joinPath(_ base: String, _ child: String) -> String {
    if child.hasPrefix("/") || child.hasPrefix("~") { return normalizePath(expandingTilde(child, home: base)) }
    if base == "/" { return normalizePath("/" + child) }
    return normalizePath(base + "/" + child)
}

public func parentPath(_ path: String) -> String {
    let path = normalizePath(path)
    if path == "/" { return "/" }
    guard let slash = path.lastIndex(of: "/") else { return "/" }
    if slash == path.startIndex { return "/" }
    return String(path[..<slash])
}

public func lastPathComponent(_ path: String) -> String {
    let path = normalizePath(path)
    guard let slash = path.lastIndex(of: "/") else { return path }
    return String(path[path.index(after: slash)...])
}

public func expandingTilde(_ raw: String, home: String) -> String {
    if raw == "~" { return home }
    if raw.hasPrefix("~/") { return joinPath(home, String(raw.dropFirst(2))) }
    return raw
}

public func pathUnderHome(_ path: String, home: String) -> String? {
    let path = normalizePath(path)
    let home = normalizePath(home)
    if path == home { return "~" }
    let prefix = home == "/" ? "/" : home + "/"
    guard path.hasPrefix(prefix) else { return nil }
    return "~/" + path.dropFirst(prefix.count)
}

public func isWithin(_ path: String, ancestor: String) -> Bool {
    let path = normalizePath(path)
    let ancestor = normalizePath(ancestor)
    if path == ancestor { return true }
    let prefix = ancestor == "/" ? "/" : ancestor + "/"
    return path.hasPrefix(prefix)
}

/// `*` stays inside one path segment. `**` crosses segments. `?` is one character
/// and does not match `/`.
public func globMatch(_ pattern: String, _ text: String) -> Bool {
    func rec(_ pi: String.Index, _ ti: String.Index) -> Bool {
        var pi = pi
        var ti = ti
        while pi < pattern.endIndex {
            if pattern[pi] == "*" {
                let afterStar = pattern.index(after: pi)
                if afterStar < pattern.endIndex, pattern[afterStar] == "*" {
                    var rest = pattern.index(after: afterStar)
                    if rest < pattern.endIndex, pattern[rest] == "/" {
                        rest = pattern.index(after: rest)
                    }
                    var cursor = ti
                    while true {
                        if rec(rest, cursor) { return true }
                        if cursor == text.endIndex { return false }
                        cursor = text.index(after: cursor)
                    }
                }
                let rest = afterStar
                var cursor = ti
                while true {
                    if rec(rest, cursor) { return true }
                    if cursor == text.endIndex || text[cursor] == "/" { return false }
                    cursor = text.index(after: cursor)
                }
            }
            if ti == text.endIndex { return false }
            if pattern[pi] == "?" {
                if text[ti] == "/" { return false }
            } else if pattern[pi] != text[ti] {
                return false
            }
            pi = pattern.index(after: pi)
            ti = text.index(after: ti)
        }
        return ti == text.endIndex
    }
    return rec(pattern.startIndex, text.startIndex)
}

public func ignoreMatches(pattern raw: String, relativePath: String, isDirectory: Bool) -> Bool {
    var pattern = raw.trimmingCharacters(in: .whitespaces)
    guard !pattern.isEmpty else { return false }
    var directoryOnly = false
    if pattern.hasSuffix("/") {
        directoryOnly = true
        pattern.removeLast()
    }
    guard !pattern.isEmpty else { return false }
    if directoryOnly && !isDirectory { return false }
    var relative = relativePath
    if relative.hasPrefix("/") { relative.removeFirst() }
    if relative.hasSuffix("/") { relative.removeLast() }
    let anchored = pattern.hasPrefix("/")
    if anchored { pattern.removeFirst() }
    let unslashed = pattern.hasSuffix("/") ? String(pattern.dropLast()) : pattern
    if !anchored && !unslashed.contains("/") {
        return relative.split(separator: "/").contains { globMatch(pattern, String($0)) }
    }
    return globMatch(pattern, relative)
}
