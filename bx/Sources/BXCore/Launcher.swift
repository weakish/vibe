import Foundation

public enum LaunchSubject: Equatable, Sendable {
    case application(bundleIdentifier: String, displayName: String)
    case command(executable: String, displayName: String)

    public var displayName: String {
        switch self {
        case .application(_, let displayName), .command(_, let displayName):
            return displayName
        }
    }

    public var bundleIdentifier: String? {
        if case .application(let bundleIdentifier, _) = self { return bundleIdentifier }
        return nil
    }

    public var command: String? {
        if case .command(let executable, _) = self { return executable }
        return nil
    }

    public var knownTool: KnownTool? {
        switch self {
        case .application(let bundleIdentifier, _):
            return Catalog.tool(bundleIdentifier: bundleIdentifier)
        case .command(let executable, _):
            return Catalog.tool(command: executable)
        }
    }
}

extension LaunchSubject: Codable {
    private enum Kind: String, Codable { case application, command }
    private enum Key: String, CodingKey { case kind, bundleIdentifier, executable, displayName }

    public init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: Key.self)
        switch try box.decode(Kind.self, forKey: .kind) {
        case .application:
            self = .application(
                bundleIdentifier: try box.decode(String.self, forKey: .bundleIdentifier),
                displayName: try box.decode(String.self, forKey: .displayName)
            )
        case .command:
            self = .command(
                executable: try box.decode(String.self, forKey: .executable),
                displayName: try box.decode(String.self, forKey: .displayName)
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var box = encoder.container(keyedBy: Key.self)
        switch self {
        case .application(let bundleIdentifier, let displayName):
            try box.encode(Kind.application, forKey: .kind)
            try box.encode(bundleIdentifier, forKey: .bundleIdentifier)
            try box.encode(displayName, forKey: .displayName)
        case .command(let executable, let displayName):
            try box.encode(Kind.command, forKey: .kind)
            try box.encode(executable, forKey: .executable)
            try box.encode(displayName, forKey: .displayName)
        }
    }
}

public struct Launcher: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var alias: String
    public var subject: LaunchSubject
    public var projectFolder: String?
    public var extraFolders: [String]
    public var extraArguments: [String]
    public var network: NetworkAccess
    public var developerTools: Bool
    public var openOtherApps: Bool
    public var sshAgent: Bool
    public var docker: Bool
    public var useInvocationFolder: Bool
    public var terminalBundleIdentifier: String?
    public var nameEdited: Bool

    public init(
        id: String,
        name: String,
        alias: String,
        subject: LaunchSubject,
        projectFolder: String?,
        extraFolders: [String] = [],
        extraArguments: [String] = [],
        network: NetworkAccess = .full,
        developerTools: Bool,
        openOtherApps: Bool,
        sshAgent: Bool = false,
        docker: Bool = false,
        useInvocationFolder: Bool = false,
        terminalBundleIdentifier: String? = nil,
        nameEdited: Bool = false
    ) {
        self.id = id
        self.name = name
        self.alias = alias
        self.subject = subject
        self.projectFolder = projectFolder
        self.extraFolders = extraFolders
        self.extraArguments = extraArguments
        self.network = network
        self.developerTools = developerTools
        self.openOtherApps = openOtherApps
        self.sshAgent = sshAgent
        self.docker = docker
        self.useInvocationFolder = useInvocationFolder
        self.terminalBundleIdentifier = terminalBundleIdentifier
        self.nameEdited = nameEdited
    }
}

public struct RunningSession: Codable, Equatable, Sendable, Identifiable {
    public var pid: Int32
    public var launcherID: String
    public var startedAt: Date

    public var id: Int32 { pid }

    public init(pid: Int32, launcherID: String, startedAt: Date) {
        self.pid = pid
        self.launcherID = launcherID
        self.startedAt = startedAt
    }
}

public struct AppState: Codable, Equatable, Sendable {
    public var launchers: [Launcher]
    public var terminalBundleIdentifier: String?
    public var sessions: [RunningSession]

    public init(launchers: [Launcher] = [], terminalBundleIdentifier: String? = nil, sessions: [RunningSession] = []) {
        self.launchers = launchers
        self.terminalBundleIdentifier = terminalBundleIdentifier
        self.sessions = sessions
    }

    public static func empty() -> AppState { AppState() }
}

public func isSafeLauncherID(_ id: String) -> Bool {
    !id.isEmpty && id.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" }
}

public func suggestedLauncherName(tool: String, projectFolder: String?) -> String {
    guard let projectFolder, !projectFolder.isEmpty else { return tool }
    return "\(tool) — \(lastPathComponent(projectFolder))"
}

public func aliasBase(from name: String) -> String {
    var result = ""
    var pendingDash = false
    for scalar in name.lowercased().unicodeScalars {
        let character = Character(scalar)
        if character.isLetter || character.isNumber {
            if pendingDash, !result.isEmpty { result.append("-") }
            pendingDash = false
            result.append(character)
        } else {
            pendingDash = true
        }
    }
    return result.isEmpty ? "launcher" : result
}

public func uniqueAlias(_ base: String, taken: Set<String>) -> String {
    let base = aliasBase(from: base)
    if !taken.contains(base) { return base }
    var index = 2
    while taken.contains("\(base)-\(index)") { index += 1 }
    return "\(base)-\(index)"
}

public func makeLauncher(
    subject: LaunchSubject,
    projectFolder: String?,
    extraFolders: [String] = [],
    takenAliases: Set<String>,
    id: String = UUID().uuidString.lowercased()
) -> Launcher {
    let tool = subject.knownTool
    let name = suggestedLauncherName(tool: subject.displayName, projectFolder: projectFolder)
    return Launcher(
        id: id,
        name: name,
        alias: uniqueAlias(name, taken: takenAliases),
        subject: subject,
        projectFolder: projectFolder.map(normalizePath),
        extraFolders: extraFolders.map(normalizePath),
        developerTools: tool?.developerTools ?? (subject.command != nil),
        openOtherApps: tool?.openOtherApps ?? (subject.bundleIdentifier != nil)
    )
}

public func renaming(_ launcher: Launcher, to name: String) -> Launcher {
    var launcher = launcher
    launcher.name = name
    launcher.nameEdited = true
    return launcher
}

public enum CLIRequest: Equatable, Sendable {
    case openApp
    case help
    case list
    case dry(alias: String, rules: Bool, environment: Bool)
    case run(alias: String, folders: [String], arguments: [String])
    case create(subject: String, folder: String?)
    case alias(String, folders: [String])
}

public func parseCLI(_ arguments: [String]) -> CLIRequest {
    let args = Array(arguments.dropFirst())
    guard let first = args.first else { return .openApp }
    switch first {
    case "help", "--help", "-h":
        return .help
    case "list":
        return .list
    case "dry":
        guard args.count >= 2 else { return .help }
        return .dry(alias: args[1], rules: args.contains("--rules"), environment: args.contains("--env"))
    case "run":
        return parseRun(Array(args.dropFirst()))
    case "create-launcher":
        guard args.count >= 2 else { return .help }
        let folder = args.count >= 3 ? args[2] : nil
        return .create(subject: args[1], folder: folder)
    default:
        return .alias(first, folders: Array(args.dropFirst()))
    }
}

private func parseRun(_ args: [String]) -> CLIRequest {
    guard let alias = args.first else { return .help }
    let rest = Array(args.dropFirst())
    let divider = rest.firstIndex(of: "--")
    let folders = divider.map { Array(rest[..<$0]) } ?? rest
    let command = divider.map { Array(rest[rest.index(after: $0)...]) } ?? []
    return .run(alias: alias, folders: folders.filter { $0 != "--rules" && $0 != "--env" }, arguments: command)
}

public func commandArguments(extra: [String], workDirectory: String?, passWorkDirectory: Bool, electron: Bool) -> [String] {
    var arguments = extra
    if electron, !arguments.contains("--no-sandbox") {
        arguments.insert("--no-sandbox", at: 0)
    }
    if passWorkDirectory, let workDirectory {
        arguments.append(workDirectory)
    }
    return arguments
}

public func pathArguments(_ arguments: [String], home: String) -> [MarkedPath] {
    arguments.compactMap { argument in
        guard !argument.hasPrefix("-") else { return nil }
        guard argument.hasPrefix("/") || argument.hasPrefix("~") || argument.hasPrefix("./") || argument.hasPrefix("../") else {
            return nil
        }
        let expanded = normalizePath(expandingTilde(argument, home: home))
        return MarkedPath(path: expanded, isDirectory: true)
    }
}

public let cliHelp = """
bx list
bx dry <alias> [--rules] [--env]
bx run <alias> [folder...] [-- arguments]
bx create-launcher <bundle-id-or-command> [folder]
bx <alias> [folder]
"""
