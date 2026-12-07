import Foundation

public struct AnyTransError: LocalizedError, Equatable, CustomStringConvertible, Sendable {
    public var message: String

    public init(message: String) {
        self.message = message
    }

    public var description: String { message }
    public var errorDescription: String? { message }
}

public enum PathSafety {
    public static func resolve(root: URL, relativePath: String) throws -> URL {
        if relativePath.hasPrefix("/") || relativePath.contains("\\") || relativePath.utf8.contains(0) {
            throw AnyTransError(message: "path escapes the library")
        }
        let parts = relativePath.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        if parts.isEmpty || parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) {
            throw AnyTransError(message: "path escapes the library")
        }
        let rootPath = root.resolvingSymlinksInPath().standardizedFileURL.path
        let prefix = rootPath == "/" ? "/" : rootPath + "/"
        var url = root
        for part in parts {
            url.appendPathComponent(part)
            // Foundation may leave a symlink unresolved when a later component is missing.
            let resolved = url.resolvingSymlinksInPath().standardizedFileURL.path
            if resolved != rootPath && !resolved.hasPrefix(prefix) {
                throw AnyTransError(message: "path escapes the library")
            }
            if (try? FileManager.default.destinationOfSymbolicLink(atPath: url.path)) != nil,
                !FileManager.default.fileExists(atPath: url.path) {
                throw AnyTransError(message: "broken symbolic link at \(url.path)")
            }
        }
        return url
    }

    public static func relative(from root: URL, to url: URL) -> String? {
        let rootPath = root.standardizedFileURL.path
        let path = url.standardizedFileURL.path
        let prefix = rootPath == "/" ? "/" : rootPath + "/"
        guard path.hasPrefix(prefix), path != rootPath else { return nil }
        return String(path.dropFirst(prefix.count))
    }

    public static func sanitizeComponent(_ component: String) -> String {
        let cleaned = component.replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
        if cleaned.isEmpty || cleaned == "." || cleaned == ".." {
            return "_"
        }
        return cleaned
    }
}

public func formatByteCount(_ bytes: Int64) -> String {
    let units = ["B", "KB", "MB", "GB", "TB"]
    var value = abs(Double(bytes))
    var unit = 0
    while value >= 1024 && unit < units.count - 1 {
        value /= 1024
        unit += 1
    }
    if unit == 0 {
        return "\(bytes) B"
    }
    let digits = value >= 10 ? 0 : 1
    return String(format: "%.\(digits)f %@", bytes < 0 ? -value : value, units[unit])
}
