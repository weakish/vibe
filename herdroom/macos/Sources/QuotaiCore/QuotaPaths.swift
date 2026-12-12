import Foundation

public enum QuotaScriptResolution: Equatable, Sendable {
    case found(String)
    case overrideMissing(String)
    case notFound
}

public enum PythonResolution: Equatable, Sendable {
    case found(String)
    case overrideMissing(String)
    case notFound
}

// The .app or .build binary sits a few directories under herdroom/. Stop before
// a quota.py higher in the tree (for example /Applications) can match.
private let quotaScriptSearchDepth = 8

public func resolveQuotaScript(
    environment: [String: String],
    executablePath: String,
    workingDirectory: String,
    isFile: (String) -> Bool
) -> QuotaScriptResolution {
    if let override = environment["QUOTAI_QUOTA_PY"], !override.isEmpty {
        let path = absolutePath(override, relativeTo: workingDirectory)
        return isFile(path) ? .found(path) : .overrideMissing(override)
    }
    if let bundled = bundledQuotaScript(forExecutable: executablePath, isFile: isFile) {
        return .found(bundled)
    }
    if let found = findQuotaScript(startingIn: parentDirectory(executablePath), isFile: isFile) {
        return .found(found)
    }
    if let found = findQuotaScript(startingIn: workingDirectory, isFile: isFile) {
        return .found(found)
    }
    return .notFound
}

public func resolvePython(
    environment: [String: String],
    path: String,
    workingDirectory: String,
    isExecutable: (String) -> Bool
) -> PythonResolution {
    if let override = environment["QUOTAI_PYTHON"], !override.isEmpty {
        let executable = absolutePath(override, relativeTo: workingDirectory)
        return isExecutable(executable) ? .found(executable) : .overrideMissing(override)
    }
    if let found = findExecutable(named: "python3", path: path, isExecutable: isExecutable) {
        return .found(found)
    }
    return .notFound
}

private func absolutePath(_ path: String, relativeTo directory: String) -> String {
    path.hasPrefix("/") ? path : joinPath(directory, path)
}

// Finder launches have a short PATH, so Homebrew and the user bin dirs would
// hide grok, agy, and codex from quota.py. Prepend the usual locations when
// they are not already present.
public func augmentedPath(home: String, current: String, workingDirectory: String) -> String {
    var prefixes = ["/opt/homebrew/bin", "/usr/local/bin"]
    if !home.isEmpty && home != "/" {
        prefixes.append(joinPath(home, ".local/bin"))
        prefixes.append(joinPath(home, "bin"))
    }
    let entries = pathEntries(current).filter { !$0.isEmpty }.map {
        absolutePath($0, relativeTo: workingDirectory)
    }
    var seen = Set(entries)
    var front: [String] = []
    for prefix in prefixes where seen.insert(prefix).inserted {
        front.append(prefix)
    }
    return (front + entries).joined(separator: ":")
}

// zsh -lc prints profile text before the marker. The path is the first line
// after QUOTAI_PATH:.
public func pathFromLoginShellOutput(_ output: String) -> String? {
    guard let range = output.range(of: "QUOTAI_PATH:") else {
        return nil
    }
    let rest = output[range.upperBound...]
    let line = rest.split(whereSeparator: \.isNewline).first.map(String.init) ?? String(rest)
    let path = line.trimmingCharacters(in: .whitespacesAndNewlines)
    return path.isEmpty ? nil : path
}

func bundledQuotaScript(forExecutable executablePath: String, isFile: (String) -> Bool) -> String? {
    let executableDir = parentDirectory(executablePath)
    guard executableDir.hasSuffix("/Contents/MacOS") else {
        return nil
    }
    let contentsDir = parentDirectory(executableDir)
    let candidate = joinPath(contentsDir, "Resources/quota.py")
    return isFile(candidate) ? candidate : nil
}

func findQuotaScript(startingIn directory: String, isFile: (String) -> Bool) -> String? {
    var current = directory
    var remaining = quotaScriptSearchDepth
    while remaining > 0 {
        if current.isEmpty {
            return nil
        }
        let candidate = joinPath(current, "quota.py")
        if isFile(candidate) {
            return candidate
        }
        if current == "/" {
            return nil
        }
        let parent = parentDirectory(current)
        if parent == current {
            return nil
        }
        current = parent
        remaining -= 1
    }
    return nil
}

public func findExecutable(named name: String, path: String, isExecutable: (String) -> Bool) -> String? {
    if name.contains("/") {
        return isExecutable(name) ? name : nil
    }
    for directory in pathEntries(path) {
        let candidate = directory.isEmpty ? name : joinPath(directory, name)
        if isExecutable(candidate) {
            return candidate
        }
    }
    return nil
}

public func parentDirectory(_ path: String) -> String {
    var trimmed = path
    while trimmed.count > 1 && trimmed.hasSuffix("/") {
        trimmed.removeLast()
    }
    guard let slash = trimmed.lastIndex(of: "/") else {
        return ""
    }
    if slash == trimmed.startIndex {
        return "/"
    }
    return String(trimmed[..<slash])
}

public func joinPath(_ directory: String, _ name: String) -> String {
    if directory.isEmpty {
        return name
    }
    if directory == "/" {
        return "/\(name)"
    }
    if directory.hasSuffix("/") {
        return directory + name
    }
    return directory + "/" + name
}

private func pathEntries(_ path: String) -> [String] {
    path.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
}
