import Foundation

public enum PathDecision: String, Equatable, Sendable {
    case unspecified
    case readWrite
    case readOnly
    case blocked
    case readable
}

public struct MarkedPath: Equatable, Sendable {
    public var path: String
    public var isDirectory: Bool

    public init(path: String, isDirectory: Bool) {
        self.path = normalizePath(path)
        self.isDirectory = isDirectory
    }
}

public struct FileSnapshot: Equatable, Sendable {
    public var directories: Set<String>
    public var files: Set<String>

    public init(directories: Set<String> = [], files: Set<String> = []) {
        self.directories = Set(directories.map(normalizePath))
        self.files = Set(files.map(normalizePath))
    }

    public func exists(_ path: String) -> Bool {
        let path = normalizePath(path)
        return directories.contains(path) || files.contains(path)
    }

    public func isDirectory(_ path: String) -> Bool {
        directories.contains(normalizePath(path))
    }

    public func children(of directory: String) -> [String] {
        let directory = normalizePath(directory)
        let prefix = directory == "/" ? "/" : directory + "/"
        var names: Set<String> = []
        for path in directories.union(files) {
            guard path != directory, path.hasPrefix(prefix) else { continue }
            let rest = path.dropFirst(prefix.count)
            if let slash = rest.firstIndex(of: "/") {
                names.insert(String(rest[..<slash]))
            } else if !rest.isEmpty {
                names.insert(String(rest))
            }
        }
        return names.sorted()
    }
}

public struct RuleFile: Equatable, Sendable {
    public var label: String
    public var text: String
    /// Patterns without a tilde resolve under this directory.
    public var baseDirectory: String
    /// `~/.bxignore` and the launcher file may grant paths outside the project.
    public var canOpenOutsideProject: Bool
    /// A project `.bxignore` can hold variables back and cannot pass one on.
    public var canPassEnvironment: Bool
    public var projectDirectory: String?
    /// `~/.bxignore` denies a name at the top of `$HOME` and inside each project.
    public var homeAndProjects: Bool

    public init(
        label: String,
        text: String,
        baseDirectory: String,
        canOpenOutsideProject: Bool,
        canPassEnvironment: Bool,
        projectDirectory: String? = nil,
        homeAndProjects: Bool = false
    ) {
        self.label = label
        self.text = text
        self.baseDirectory = baseDirectory
        self.canOpenOutsideProject = canOpenOutsideProject
        self.canPassEnvironment = canPassEnvironment
        self.projectDirectory = projectDirectory
        self.homeAndProjects = homeAndProjects
    }
}

struct AppliedPathRule: Equatable {
    var path: String
    var isDirectory: Bool
    var decision: PathDecision
    var label: String
    var restrictsPriorAccess = false
}

struct AppliedEnvRule: Equatable {
    var pass: Bool
    var pattern: String
    var label: String
}

enum ParsedLine: Equatable {
    case path(decision: PathDecision, pattern: String)
    case environment(pass: Bool, pattern: String)
    case selfProtected
}

func parseRuleLine(_ raw: String) -> ParsedLine? {
    let line = raw.trimmingCharacters(in: .whitespaces)
    guard !line.isEmpty, !line.hasPrefix("#") else { return nil }
    if line == "/" || line == "." { return .selfProtected }
    if line.hasPrefix("\\$") {
        return .path(decision: .blocked, pattern: String(line.dropFirst()))
    }
    if line.hasPrefix("!$") {
        let pattern = line.dropFirst(2).trimmingCharacters(in: .whitespaces)
        guard !pattern.isEmpty else { return nil }
        return .environment(pass: true, pattern: String(pattern))
    }
    if line.hasPrefix("$") {
        let pattern = line.dropFirst().trimmingCharacters(in: .whitespaces)
        guard !pattern.isEmpty else { return nil }
        return .environment(pass: false, pattern: String(pattern))
    }
    let upper = line.uppercased()
    if upper.hasPrefix("RW:") {
        return .path(decision: .readWrite, pattern: cleanedPattern(line, dropping: 3))
    }
    if upper.hasPrefix("RO:") {
        return .path(decision: .readOnly, pattern: cleanedPattern(line, dropping: 3))
    }
    if line.hasPrefix("!") {
        let pattern = cleanedPattern(line, dropping: 1)
        guard !pattern.isEmpty else { return nil }
        return .path(decision: .readable, pattern: pattern)
    }
    return .path(decision: .blocked, pattern: line)
}

private func cleanedPattern(_ line: String, dropping count: Int) -> String {
    String(line.dropFirst(count)).trimmingCharacters(in: .whitespaces)
}

func lineOpens(_ decision: PathDecision) -> Bool {
    decision == .readWrite || decision == .readOnly || decision == .readable
}

public func ruleTextSelfProtects(_ text: String) -> Bool {
    for raw in text.split(whereSeparator: \.isNewline) {
        if parseRuleLine(String(raw)) == .selfProtected { return true }
    }
    return false
}

struct CompiledRules: Equatable {
    var paths: [AppliedPathRule]
    var environment: [AppliedEnvRule]
}

func compileRules(_ files: [RuleFile], home: String, workDirectories: [String], tree: FileSnapshot) -> CompiledRules {
    var paths: [AppliedPathRule] = []
    var environment: [AppliedEnvRule] = []
    let home = normalizePath(home)
    for file in files {
        let base = normalizePath(file.baseDirectory)
        for raw in file.text.split(whereSeparator: \.isNewline) {
            guard let parsed = parseRuleLine(String(raw)) else { continue }
            switch parsed {
            case .selfProtected:
                continue
            case .environment(let pass, let pattern):
                if pass && !file.canPassEnvironment { continue }
                environment.append(AppliedEnvRule(pass: pass, pattern: pattern, label: file.label))
            case .path(let decision, let pattern):
                if lineOpens(decision) && !file.canOpenOutsideProject && patternEscapesProject(pattern, project: file.projectDirectory) {
                    continue
                }
                let expanded = expandPathPattern(
                    pattern,
                    decision: decision,
                    base: base,
                    home: home,
                    workDirectories: workDirectories,
                    tree: tree,
                    homeAndProjects: file.homeAndProjects
                )
                for match in expanded {
                    paths.append(
                        AppliedPathRule(
                            path: match.path,
                            isDirectory: match.isDirectory,
                            decision: decision,
                            label: file.label,
                            restrictsPriorAccess: !file.canOpenOutsideProject
                        )
                    )
                }
            }
        }
    }
    return CompiledRules(paths: paths, environment: environment)
}

private func patternEscapesProject(_ pattern: String, project: String?) -> Bool {
    let trimmed = pattern.trimmingCharacters(in: .whitespaces)
    if trimmed.hasPrefix("~") || trimmed.hasPrefix("/") { return true }
    guard let project else { return false }
    let absolute = normalizePath(joinPath(project, stripIgnoreSyntax(trimmed)))
    return !isWithin(absolute, ancestor: normalizePath(project))
}

private func stripIgnoreSyntax(_ pattern: String) -> String {
    var pattern = pattern
    if pattern.hasPrefix("/") { pattern.removeFirst() }
    if pattern.hasSuffix("/") { pattern.removeLast() }
    return pattern
}

/// `~/.bxignore` deny lines apply at the top of `$HOME` and, without a slash,
/// recursively inside each project. Launcher rules resolve against `$HOME`.
private func expandPathPattern(
    _ pattern: String,
    decision: PathDecision,
    base: String,
    home: String,
    workDirectories: [String],
    tree: FileSnapshot,
    homeAndProjects: Bool
) -> [MarkedPath] {
    let trimmed = pattern.trimmingCharacters(in: .whitespaces)
    guard !trimmed.isEmpty else { return [] }
    if trimmed.hasPrefix("~") || trimmed.hasPrefix("/") {
        return expandConcrete(trimmed, decision: decision, home: home, tree: tree)
    }
    let hasGlob = trimmed.contains("*") || trimmed.contains("?") || trimmed.contains("[")
    let directoryOnly = trimmed.hasSuffix("/")
    let body = directoryOnly ? String(trimmed.dropLast()) : trimmed
    let rooted = body.hasPrefix("/")
    let comparable = rooted ? String(body.dropFirst()) : body
    let containsSlash = comparable.contains("/")

    if homeAndProjects && decision == .blocked {
        var matches: [MarkedPath] = []
        if containsSlash || rooted {
            matches.append(contentsOf: matchRelative(trimmed, under: home, tree: tree, recursive: true, topLevelOnly: false))
        } else {
            matches.append(contentsOf: matchRelative(trimmed, under: home, tree: tree, recursive: false, topLevelOnly: true))
        }
        let deep = !containsSlash && !rooted
        for work in workDirectories {
            matches.append(contentsOf: matchRelative(trimmed, under: normalizePath(work), tree: tree, recursive: deep, topLevelOnly: false))
        }
        return uniquePaths(matches)
    }

    if !hasGlob && !containsSlash && !rooted {
        let absolute = joinPath(base, body)
        if decision == .blocked {
            return matchRelative(trimmed, under: base, tree: tree, recursive: true, topLevelOnly: false)
        }
        return [directoryHint(absolute, decision: decision, directoryOnly: directoryOnly, tree: tree)]
    }
    if !hasGlob {
        let absolute = joinPath(base, comparable)
        if decision == .blocked && !tree.exists(absolute) { return [] }
        return [directoryHint(absolute, decision: decision, directoryOnly: directoryOnly || tree.isDirectory(absolute), tree: tree)]
    }
    return matchRelative(trimmed, under: base, tree: tree, recursive: !containsSlash && !rooted, topLevelOnly: false)
}

private func expandConcrete(_ pattern: String, decision: PathDecision, home: String, tree: FileSnapshot) -> [MarkedPath] {
    let directoryOnly = pattern.hasSuffix("/")
    let absolute = normalizePath(expandingTilde(pattern, home: home))
    let hasGlob = absolute.contains("*") || absolute.contains("?") || absolute.contains("[")
    if !hasGlob {
        if directoryOnly && tree.files.contains(absolute) { return [] }
        if decision == .blocked && !tree.exists(absolute) { return [] }
        return [directoryHint(absolute, decision: decision, directoryOnly: directoryOnly, tree: tree)]
    }
    let base = globBase(absolute)
    let prefixLength = base == "/" ? 1 : base.count + 1
    let relative = "/" + String(absolute.dropFirst(prefixLength)) + (directoryOnly ? "/" : "")
    return matchRelative(relative, under: base, tree: tree, recursive: true, topLevelOnly: false)
}

private func globBase(_ absolute: String) -> String {
    let parts = absolute.split(separator: "/", omittingEmptySubsequences: false)
    var kept: [String] = []
    for part in parts.dropFirst() {
        if part.contains("*") || part.contains("?") || part.contains("[") { break }
        kept.append(String(part))
    }
    if kept.isEmpty { return "/" }
    return "/" + kept.joined(separator: "/")
}

private func matchRelative(
    _ pattern: String,
    under base: String,
    tree: FileSnapshot,
    recursive: Bool,
    topLevelOnly: Bool
) -> [MarkedPath] {
    let base = normalizePath(base)
    var matches: [MarkedPath] = []
    for path in listed(under: base, tree: tree, recursive: recursive && !topLevelOnly) {
        let relative = relativeToBase(path.path, base: base)
        guard ignoreMatches(pattern: pattern, relativePath: relative, isDirectory: path.isDirectory) else { continue }
        if topLevelOnly && relative.contains("/") { continue }
        matches.append(path)
    }
    return matches
}

private func listed(under base: String, tree: FileSnapshot, recursive: Bool) -> [MarkedPath] {
    let base = normalizePath(base)
    let prefix = base == "/" ? "/" : base + "/"
    var matches: [MarkedPath] = []
    for directory in tree.directories where directory != base && directory.hasPrefix(prefix) {
        if !recursive && directory.dropFirst(prefix.count).contains("/") { continue }
        matches.append(MarkedPath(path: directory, isDirectory: true))
    }
    for file in tree.files where file.hasPrefix(prefix) {
        if !recursive && file.dropFirst(prefix.count).contains("/") { continue }
        matches.append(MarkedPath(path: file, isDirectory: false))
    }
    return matches
}

private func relativeToBase(_ path: String, base: String) -> String {
    if base == "/" { return String(normalizePath(path).dropFirst()) }
    let prefix = base + "/"
    let path = normalizePath(path)
    if path == base { return "" }
    return String(path.dropFirst(prefix.count))
}

private func directoryHint(_ path: String, decision: PathDecision, directoryOnly: Bool, tree: FileSnapshot) -> MarkedPath {
    let path = normalizePath(path)
    if tree.isDirectory(path) { return MarkedPath(path: path, isDirectory: true) }
    if tree.files.contains(path) { return MarkedPath(path: path, isDirectory: false) }
    let asDirectory = directoryOnly || decision == .readWrite || decision == .readOnly
    return MarkedPath(path: path, isDirectory: asDirectory)
}

private func uniquePaths(_ paths: [MarkedPath]) -> [MarkedPath] {
    var seen: Set<String> = []
    var unique: [MarkedPath] = []
    for path in paths {
        if seen.insert(path.path).inserted { unique.append(path) }
    }
    return unique
}

public enum RuleEdit: Equatable, Sendable {
    case readWrite
    case readOnly
    case blocked
    case clear
}

public func upsertPathRule(text: String, path: String, home: String, edit: RuleEdit) -> String {
    let display = ruleDisplayPath(path, home: home)
    let kept = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map(String.init).filter { raw in
        guard let parsed = parseRuleLine(raw), case .path(_, let pattern) = parsed else { return true }
        return !sameRuleTarget(pattern, display: display, home: home)
    }
    var lines = trimBlankEdges(kept)
    switch edit {
    case .clear:
        break
    case .readWrite:
        lines.append("RW: \(display)")
    case .readOnly:
        lines.append("RO: \(display)")
    case .blocked:
        lines.append(display)
    }
    if lines.isEmpty { return "" }
    return lines.joined(separator: "\n") + "\n"
}

public func upsertEnvironmentRule(text: String, name: String, pass: Bool, clear: Bool) -> String {
    let kept = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map(String.init).filter { raw in
        guard let parsed = parseRuleLine(raw), case .environment(_, let pattern) = parsed else { return true }
        return pattern.caseInsensitiveCompare(name) != .orderedSame
    }
    var lines = trimBlankEdges(kept)
    if !clear {
        lines.append(pass ? "!$\(name)" : "$\(name)")
    }
    if lines.isEmpty { return "" }
    return lines.joined(separator: "\n") + "\n"
}

private func trimBlankEdges(_ lines: [String]) -> [String] {
    var lines = lines
    while lines.last?.trimmingCharacters(in: .whitespaces).isEmpty == true { lines.removeLast() }
    return lines
}

func ruleDisplayPath(_ path: String, home: String) -> String {
    if let homePath = pathUnderHome(path, home: home) { return homePath }
    return normalizePath(path)
}

private func sameRuleTarget(_ pattern: String, display: String, home: String) -> Bool {
    let pattern = pattern.trimmingCharacters(in: .whitespaces)
    if pattern.contains("*") || pattern.contains("?") || pattern.contains("[") { return false }
    let left = normalizePath(expandingTilde(pattern.hasSuffix("/") ? String(pattern.dropLast()) : pattern, home: home))
    let right = normalizePath(expandingTilde(display, home: home))
    return left == right
}

public func environmentNameLooksSecret(_ name: String) -> Bool {
    let upper = name.uppercased()
    if upper.hasPrefix("OP_SESSION") { return true }
    return ["TOKEN", "SECRET", "PASSWORD", "API_KEY"].contains { upper.contains($0) }
}

public func environmentPatternMatches(_ pattern: String, name: String) -> Bool {
    globMatch(pattern.uppercased(), name.uppercased())
}
