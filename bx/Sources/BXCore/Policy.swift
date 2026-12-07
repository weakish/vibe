import Foundation

public struct PolicyRequest: Equatable, Sendable {
    public var home: String
    public var workDirectories: [String]
    public var extraReadWrite: [MarkedPath]
    public var tree: FileSnapshot
    public var ruleFiles: [RuleFile]
    public var network: NetworkAccess
    public var developerTools: Bool
    public var openOtherApps: Bool
    public var sshAgent: Bool
    public var docker: Bool
    public var otherUserHomes: [String]
    public var volumesPresent: Bool
    public var supportDirectories: [String]
    public var preferenceFile: String?
    public var environment: [String: String]
    public var credentialNames: [String]
    public var ruleFilePaths: [String]
    /// Directories inside a project that asked to be unreachable. A work directory
    /// itself is refused instead of launched.
    public var selfProtectedDirectories: [String]

    public init(
        home: String,
        workDirectories: [String],
        extraReadWrite: [MarkedPath] = [],
        tree: FileSnapshot,
        ruleFiles: [RuleFile] = [],
        network: NetworkAccess = .full,
        developerTools: Bool = true,
        openOtherApps: Bool = true,
        sshAgent: Bool = false,
        docker: Bool = false,
        otherUserHomes: [String] = [],
        volumesPresent: Bool = false,
        supportDirectories: [String] = [],
        preferenceFile: String? = nil,
        environment: [String: String] = [:],
        credentialNames: [String] = [],
        ruleFilePaths: [String] = [],
        selfProtectedDirectories: [String] = []
    ) {
        self.home = home
        self.workDirectories = workDirectories
        self.extraReadWrite = extraReadWrite
        self.tree = tree
        self.ruleFiles = ruleFiles
        self.network = network
        self.developerTools = developerTools
        self.openOtherApps = openOtherApps
        self.sshAgent = sshAgent
        self.docker = docker
        self.otherUserHomes = otherUserHomes
        self.volumesPresent = volumesPresent
        self.supportDirectories = supportDirectories
        self.preferenceFile = preferenceFile
        self.environment = environment
        self.credentialNames = credentialNames
        self.ruleFilePaths = ruleFilePaths
        self.selfProtectedDirectories = selfProtectedDirectories
    }
}

public struct EnvironmentDecision: Equatable, Sendable {
    public var name: String
    public var passed: Bool
    public var reason: String
}

public struct ResolvedPolicy: Equatable, Sendable {
    public var readWrite: [String]
    public var readOnly: [String]
    public var blocked: [String]
    public var warnings: [String]
    public var environment: [EnvironmentDecision]
    public var profile: String
    public var network: NetworkAccess
    public var openOtherApps: Bool
}

public enum PolicyError: Error, Equatable, CustomStringConvertible, LocalizedError {
    case selfProtected(String)
    case alreadySandboxed(String)

    public var description: String {
        switch self {
        case .selfProtected(let path):
            return "\(path) protects itself. BX will not open it."
        case .alreadySandboxed(let marker):
            return "Already inside a sandbox (\(marker)). BX will not nest another one."
        }
    }

    public var errorDescription: String? { description }
}

public func resolvePolicy(_ request: PolicyRequest) throws -> ResolvedPolicy {
    let home = normalizePath(request.home)
    let work = request.workDirectories.map(normalizePath)
    for directory in work {
        if request.selfProtectedDirectories.contains(where: { isWithin(directory, ancestor: normalizePath($0)) }) {
            throw PolicyError.selfProtected(directory)
        }
    }
    let engine = PolicyEngine(request: request, home: home, work: work)
    return engine.resolve()
}

public func accessOf(_ path: String, policy: ResolvedPolicy) -> PathDecision? {
    let path = normalizePath(path)
    var best: (length: Int, decision: PathDecision)?
    func consider(_ paths: [String], _ decision: PathDecision) {
        for candidate in paths {
            let candidate = normalizePath(candidate)
            guard isWithin(path, ancestor: candidate) else { continue }
            if best == nil || candidate.count >= best!.length {
                best = (candidate.count, decision)
            }
        }
    }
    consider(policy.blocked, .blocked)
    consider(policy.readOnly, .readOnly)
    consider(policy.readWrite, .readWrite)
    return best?.decision
}

public func dryText(_ policy: ResolvedPolicy) -> String {
    var lines: [String] = []
    func section(_ title: String, _ paths: [String]) {
        lines.append(title)
        if paths.isEmpty {
            lines.append("  (none)")
        } else {
            for path in paths { lines.append("  \(path)") }
        }
    }
    section("read-write", policy.readWrite)
    section("read-only", policy.readOnly)
    section("blocked", policy.blocked)
    if !policy.warnings.isEmpty {
        lines.append("warnings")
        for warning in policy.warnings { lines.append("  \(warning)") }
    }
    return lines.joined(separator: "\n") + "\n"
}

public func environmentText(_ policy: ResolvedPolicy) -> String {
    policy.environment.map { decision in
        let mark = decision.passed ? "pass" : "hold"
        return "\(mark)\t\(decision.name)\t\(decision.reason)"
    }.joined(separator: "\n") + (policy.environment.isEmpty ? "" : "\n")
}

public func sandboxNestingMarker(_ environment: [String: String]) -> String? {
    for key in ["BX_SANDBOX", "CODEBOX_SANDBOX"] where environment[key] == "1" {
        return key
    }
    return nil
}

private struct PolicyEngine {
    var request: PolicyRequest
    var home: String
    var work: [String]
    var protected: [MarkedPath] = []
    var rules: [AppliedPathRule] = []
    var permissive: [String] = []

    func resolve() -> ResolvedPolicy {
        var engine = self
        engine.protected = builtinProtectedPaths(
            home: home,
            tree: request.tree,
            developerTools: request.developerTools,
            docker: request.docker
        )
        if request.volumesPresent {
            engine.protected.append(MarkedPath(path: "/Volumes", isDirectory: true))
        }
        for userHome in request.otherUserHomes {
            let path = normalizePath(userHome)
            if path != home { engine.protected.append(MarkedPath(path: path, isDirectory: true)) }
        }
        if !request.sshAgent, let socket = request.environment["SSH_AUTH_SOCK"], socket.hasPrefix("/") {
            engine.protected.append(MarkedPath(path: normalizePath(socket), isDirectory: false))
        }

        engine.rules = engine.runtimeGrants()
        let compiled = compileRules(request.ruleFiles, home: home, workDirectories: work, tree: request.tree)
        engine.rules.append(contentsOf: compiled.paths)
        for directory in request.selfProtectedDirectories.map(normalizePath) {
            guard !work.contains(where: { isWithin($0, ancestor: directory) }) else { continue }
            engine.rules.append(
                AppliedPathRule(path: directory, isDirectory: true, decision: .blocked, label: "self-protected")
            )
        }
        for path in request.ruleFilePaths where engine.ruled(path) != .blocked {
            engine.rules.append(
                AppliedPathRule(path: normalizePath(path), isDirectory: false, decision: .readOnly, label: "rule-file")
            )
        }
        engine.permissive = engine.openingPaths()

        var report: [String: PathDecision] = [:]
        var profilePaths: [String: MarkedPath] = [:]
        var profileDecisions: [String: PathDecision] = [:]

        func remember(_ path: MarkedPath, _ decision: PathDecision, inProfile: Bool) {
            let marked = MarkedPath(path: path.path, isDirectory: path.isDirectory || request.tree.isDirectory(path.path))
            report[marked.path] = decision
            guard inProfile, decision == .blocked || decision == .readOnly else { return }
            profileDecisions[marked.path] = decision
            profilePaths[marked.path] = marked
        }

        for rule in engine.rules {
            let decision = engine.finalDecision(rule.path)
            let hole = engine.hasHole(rule.path, parent: decision)
            switch decision {
            case .readWrite:
                remember(MarkedPath(path: rule.path, isDirectory: rule.isDirectory), .readWrite, inProfile: false)
            case .readOnly, .blocked:
                remember(MarkedPath(path: rule.path, isDirectory: rule.isDirectory), decision, inProfile: !hole)
            case .readable, .unspecified:
                break
            }
        }
        engine.walk(home, remember: remember)
        for path in engine.protected {
            engine.emitProtected(path, remember: remember)
        }
        for name in shellInitFiles {
            let path = joinPath(home, name)
            if engine.finalDecision(path) == .readOnly {
                let hole = engine.hasHole(path, parent: .readOnly)
                remember(MarkedPath(path: path, isDirectory: false), .readOnly, inProfile: !hole)
            }
        }

        var warnings: [String] = []
        for path in engine.protected {
            let decision = engine.finalDecision(path.path)
            if decision != .blocked {
                warnings.append("A rule re-exposes \(path.path), which is protected by default.")
            }
        }

        func listed(_ decision: PathDecision) -> [String] {
            report.keys.filter { report[$0] == decision }.sorted()
        }
        let blocked = listed(.blocked)
        let readOnly = listed(.readOnly)
        let readWrite = listed(.readWrite)
        func profileList(_ decision: PathDecision) -> [MarkedPath] {
            profileDecisions.keys.filter { profileDecisions[$0] == decision }.sorted().map { path in
                profilePaths[path] ?? MarkedPath(path: path, isDirectory: request.tree.isDirectory(path))
            }
        }
        let profile = renderProfile(
            blocked: profileList(.blocked),
            readOnly: profileList(.readOnly),
            network: request.network,
            openOtherApps: request.openOtherApps
        )
        return ResolvedPolicy(
            readWrite: readWrite,
            readOnly: readOnly,
            blocked: blocked,
            warnings: warnings,
            environment: environmentDecisions(compiled.environment),
            profile: profile,
            network: request.network,
            openOtherApps: request.openOtherApps
        )
    }

    func runtimeGrants() -> [AppliedPathRule] {
        var grants: [AppliedPathRule] = []
        func add(_ path: String, _ decision: PathDecision, directory: Bool, label: String = "runtime") {
            grants.append(AppliedPathRule(path: normalizePath(path), isDirectory: directory, decision: decision, label: label))
        }
        for directory in work {
            add(directory, .readWrite, directory: true, label: "project")
        }
        for extra in request.extraReadWrite {
            add(extra.path, .readWrite, directory: extra.isDirectory, label: "project")
        }
        add(joinPath(home, "Library/Caches"), .readWrite, directory: true)
        add(joinPath(home, "Library/Logs"), .readWrite, directory: true)
        add(joinPath(home, "Library/Saved Application State"), .readWrite, directory: true)
        add(joinPath(home, "Library/Preferences"), .readOnly, directory: true)
        add(joinPath(home, "Library/Fonts"), .readOnly, directory: true)
        add(joinPath(home, "Library/ColorSync"), .readOnly, directory: true)
        if let preferenceFile = request.preferenceFile {
            add(preferenceFile, .readWrite, directory: false)
        }
        for support in request.supportDirectories {
            add(support, .readWrite, directory: true)
        }
        if request.developerTools {
            add(joinPath(home, ".config"), .readWrite, directory: true)
            add(joinPath(home, ".local"), .readWrite, directory: true)
            add(joinPath(home, ".gitconfig"), .readOnly, directory: false)
        }
        return grants
    }

    func openingPaths() -> [String] {
        rules.compactMap { rule in
            guard lineOpens(rule.decision) else { return nil }
            let decision = ruled(rule.path)
            return lineOpens(decision) ? rule.path : nil
        }
    }

    func ruled(_ path: String) -> PathDecision {
        let path = normalizePath(path)
        var decision: PathDecision = .unspecified
        if protected.contains(where: { isWithin(path, ancestor: $0.path) }) {
            decision = .blocked
        } else if shellInitFiles.contains(where: { path == joinPath(home, $0) }) {
            decision = .readOnly
        }
        var projectAccess: (label: String, prior: PathDecision)?
        for rule in rules {
            guard covers(rule, path) else { continue }
            if rule.restrictsPriorAccess {
                if projectAccess?.label != rule.label {
                    projectAccess = (rule.label, decision)
                }
            } else {
                projectAccess = nil
            }
            if lineOpens(rule.decision), grantSkipsProtected(rule, path) { continue }
            if let prior = projectAccess?.prior, lineOpens(rule.decision) {
                switch prior {
                case .blocked, .unspecified, .readOnly:
                    decision = prior
                case .readWrite, .readable:
                    decision = rule.decision
                }
            } else {
                decision = rule.decision
            }
        }
        return decision
    }

    func finalDecision(_ path: String) -> PathDecision {
        let path = normalizePath(path)
        let decision = ruled(path)
        if decision != .unspecified { return decision }
        if shouldDefaultBlock(path) { return .blocked }
        return .unspecified
    }

    func shouldDefaultBlock(_ path: String) -> Bool {
        let path = normalizePath(path)
        if path == home || permissive.contains(where: { path == $0 || $0.hasPrefix(path + "/") }) { return false }
        if permissive.contains(where: { isWithin(path, ancestor: $0) && path != $0 }) { return false }
        if path == "/Volumes" || path.hasPrefix("/Volumes/") { return request.volumesPresent }
        if request.otherUserHomes.contains(where: { isWithin(path, ancestor: normalizePath($0)) && normalizePath($0) != home }) {
            return true
        }
        guard isWithin(path, ancestor: home), path != home else { return false }
        let parent = parentPath(path)
        if parent == home {
            let name = lastPathComponent(path)
            if name == "Library" || name.hasPrefix(".") { return false }
            return true
        }
        return permissive.contains { $0.hasPrefix(parent + "/") }
    }

    func grantSkipsProtected(_ rule: AppliedPathRule, _ path: String) -> Bool {
        for protectedPath in protected {
            let pathInProtected = isWithin(path, ancestor: protectedPath.path)
            let ruleIsAncestor = protectedPath.path != rule.path && isWithin(protectedPath.path, ancestor: rule.path)
            if pathInProtected && ruleIsAncestor { return true }
        }
        return false
    }

    func covers(_ rule: AppliedPathRule, _ path: String) -> Bool {
        if path == rule.path { return true }
        return rule.isDirectory && isWithin(path, ancestor: rule.path)
    }

    func descendants(of path: String) -> [String] {
        let prefix = path == "/" ? "/" : path + "/"
        var found: [String] = []
        for directory in request.tree.directories where directory.hasPrefix(prefix) { found.append(directory) }
        for file in request.tree.files where file.hasPrefix(prefix) { found.append(file) }
        for rule in rules where rule.path.hasPrefix(prefix) { found.append(rule.path) }
        for protectedPath in protected where protectedPath.path.hasPrefix(prefix) { found.append(protectedPath.path) }
        return found
    }

    func hasHole(_ path: String, parent: PathDecision) -> Bool {
        for candidate in descendants(of: path) {
            let child = finalDecision(candidate)
            switch parent {
            case .blocked:
                if child != .blocked { return true }
            case .readOnly:
                if child == .readWrite || child == .readable { return true }
            case .readWrite, .readable, .unspecified:
                if child == .blocked || child == .readOnly { return true }
            }
        }
        return false
    }

    func walk(_ directory: String, remember: (MarkedPath, PathDecision, Bool) -> Void) {
        guard request.tree.isDirectory(directory) || directory == home else { return }
        for name in request.tree.children(of: directory) {
            if directory == home, name.hasPrefix(".") { continue }
            let path = joinPath(directory, name)
            let marked = MarkedPath(path: path, isDirectory: request.tree.isDirectory(path))
            let decision = finalDecision(path)
            let hole = hasHole(path, parent: decision)
            if hole, request.tree.isDirectory(path) {
                if decision == .blocked || decision == .readOnly {
                    remember(marked, decision, false)
                }
                walk(path, remember: remember)
                continue
            }
            switch decision {
            case .blocked, .readOnly:
                remember(marked, decision, true)
            case .readWrite, .readable, .unspecified:
                break
            }
        }
    }

    func emitProtected(_ path: MarkedPath, remember: (MarkedPath, PathDecision, Bool) -> Void) {
        let decision = finalDecision(path.path)
        let hole = hasHole(path.path, parent: decision)
        if hole, request.tree.isDirectory(path.path) {
            if decision == .blocked || decision == .readOnly {
                remember(path, decision, false)
            }
            walk(path.path, remember: remember)
            return
        }
        switch decision {
        case .blocked, .readOnly:
            remember(path, decision, true)
        case .readWrite:
            remember(path, .readWrite, false)
        case .readable, .unspecified:
            break
        }
    }

    func environmentDecisions(_ envRules: [AppliedEnvRule]) -> [EnvironmentDecision] {
        request.environment.keys.sorted().map { name in
            var passed = true
            var reason = "ordinary variable"
            if environmentNameLooksSecret(name) {
                passed = false
                reason = "name looks like a credential"
            }
            if request.credentialNames.contains(name) {
                passed = true
                reason = "this tool keeps this key"
            }
            for rule in envRules where environmentPatternMatches(rule.pattern, name: name) {
                passed = rule.pass
                reason = rule.pass ? "!\(rule.label) $\(rule.pattern)" : "\(rule.label) $\(rule.pattern)"
            }
            if name == "SSH_AUTH_SOCK", !request.sshAgent {
                passed = false
                reason = "ssh agent is off"
            }
            if name == "DOCKER_HOST", !request.docker {
                passed = false
                reason = "docker is off"
            }
            return EnvironmentDecision(name: name, passed: passed, reason: reason)
        }
    }
}

func renderProfile(
    blocked: [MarkedPath],
    readOnly: [MarkedPath],
    network: NetworkAccess,
    openOtherApps: Bool
) -> String {
    var lines = [
        "; BX sandbox profile",
        "",
        "(version 1)",
        "(allow default)",
    ]
    // Seatbelt deny wins over allow, so a parent subpath deny would hide a
    // grant inside it. Callers split those parents before this text is built.
    for block in [
        denyBlock("Blocked paths", verb: "file*", paths: blocked),
        denyBlock("Read-only paths", verb: "file-write*", paths: readOnly),
    ] where !block.isEmpty {
        lines.append("")
        lines.append(block)
    }
    switch network {
    case .full:
        break
    case .localhost:
        lines.append("")
        lines.append(
            """
            ; This Mac only
            (deny network*)
            (allow network-inbound (local ip "localhost:*"))
            (allow network-outbound (remote ip "localhost:*"))
            (allow network-inbound (local ip "127.0.0.1:*"))
            (allow network-outbound (remote ip "127.0.0.1:*"))
            (allow network-inbound (local ip "::1:*"))
            (allow network-outbound (remote ip "::1:*"))
            """
        )
    case .none:
        lines.append("")
        lines.append("; No network\n(deny network*)")
    }
    if !openOtherApps {
        lines.append("")
        lines.append("; Keep open(1) inside the sandbox from starting unsandboxed apps\n(deny process-exec*\n  (literal \"/usr/bin/open\")\n)")
    }
    return lines.joined(separator: "\n") + "\n"
}

private func denyBlock(_ comment: String, verb: String, paths: [MarkedPath]) -> String {
    let unique = Dictionary(paths.map { ($0.path, $0) }, uniquingKeysWith: { _, next in next })
        .values.sorted { $0.path < $1.path }
    guard !unique.isEmpty else { return "" }
    let body = unique.map { path in
        let filter = path.isDirectory ? "subpath" : "literal"
        return "  (\(filter) \"\(sbplEscape(path.path))\")"
    }.joined(separator: "\n")
    return "; \(comment)\n(deny \(verb)\n\(body)\n)"
}

private func sbplEscape(_ path: String) -> String {
    path
        .replacingOccurrences(of: "\\", with: "\\\\")
        .replacingOccurrences(of: "\"", with: "\\\"")
        .replacingOccurrences(of: "\n", with: "\\n")
}
