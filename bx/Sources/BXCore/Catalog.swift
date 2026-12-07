import Foundation

public enum NetworkAccess: String, Codable, Equatable, Sendable, CaseIterable {
    case full
    case localhost
    case none
}

public struct KnownTool: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var bundleIdentifier: String?
    public var command: String?
    public var developerTools: Bool
    public var openOtherApps: Bool
    public var passWorkDirectory: Bool
    /// `~/Library/Application Support/<this>`, or a path already under Library.
    public var supportDirectory: String?
    public var credentialEnvironment: [String]

    public init(
        id: String,
        name: String,
        bundleIdentifier: String? = nil,
        command: String? = nil,
        developerTools: Bool,
        openOtherApps: Bool,
        passWorkDirectory: Bool,
        supportDirectory: String? = nil,
        credentialEnvironment: [String] = []
    ) {
        self.id = id
        self.name = name
        self.bundleIdentifier = bundleIdentifier
        self.command = command
        self.developerTools = developerTools
        self.openOtherApps = openOtherApps
        self.passWorkDirectory = passWorkDirectory
        self.supportDirectory = supportDirectory
        self.credentialEnvironment = credentialEnvironment
    }
}

public enum Catalog {
    public static let tools: [KnownTool] = [
        KnownTool(id: "code", name: "Visual Studio Code", bundleIdentifier: "com.microsoft.VSCode", developerTools: true, openOtherApps: true, passWorkDirectory: true, supportDirectory: "Code"),
        KnownTool(id: "codium", name: "VSCodium", bundleIdentifier: "com.vscodium", developerTools: true, openOtherApps: true, passWorkDirectory: true, supportDirectory: "VSCodium"),
        KnownTool(id: "cursor", name: "Cursor", bundleIdentifier: "com.todesktop.230313mzl4w4u92", developerTools: true, openOtherApps: true, passWorkDirectory: true, supportDirectory: "Cursor"),
        KnownTool(id: "windsurf", name: "Windsurf", bundleIdentifier: "com.exafunction.windsurf", developerTools: true, openOtherApps: true, passWorkDirectory: true, supportDirectory: "Windsurf"),
        KnownTool(id: "zed", name: "Zed", bundleIdentifier: "dev.zed.Zed", developerTools: true, openOtherApps: true, passWorkDirectory: true, supportDirectory: "Zed"),
        KnownTool(id: "xcode", name: "Xcode", bundleIdentifier: "com.apple.dt.Xcode", developerTools: true, openOtherApps: true, passWorkDirectory: false, supportDirectory: "Developer/Xcode"),
        KnownTool(id: "intellij", name: "IntelliJ IDEA", bundleIdentifier: "com.jetbrains.intellij", developerTools: true, openOtherApps: true, passWorkDirectory: true, supportDirectory: "JetBrains"),
        KnownTool(id: "pycharm", name: "PyCharm", bundleIdentifier: "com.jetbrains.pycharm", developerTools: true, openOtherApps: true, passWorkDirectory: true, supportDirectory: "JetBrains"),
        KnownTool(id: "webstorm", name: "WebStorm", bundleIdentifier: "com.jetbrains.WebStorm", developerTools: true, openOtherApps: true, passWorkDirectory: true, supportDirectory: "JetBrains"),
        KnownTool(id: "clion", name: "CLion", bundleIdentifier: "com.jetbrains.CLion", developerTools: true, openOtherApps: true, passWorkDirectory: true, supportDirectory: "JetBrains"),
        KnownTool(id: "goland", name: "GoLand", bundleIdentifier: "com.jetbrains.goland", developerTools: true, openOtherApps: true, passWorkDirectory: true, supportDirectory: "JetBrains"),
        KnownTool(id: "terminal", name: "Terminal", bundleIdentifier: "com.apple.Terminal", developerTools: true, openOtherApps: true, passWorkDirectory: false),
        KnownTool(id: "iterm", name: "iTerm2", bundleIdentifier: "com.googlecode.iterm2", developerTools: true, openOtherApps: true, passWorkDirectory: false, supportDirectory: "iTerm2"),
        KnownTool(id: "ghostty", name: "Ghostty", bundleIdentifier: "com.mitchellh.ghostty", developerTools: true, openOtherApps: true, passWorkDirectory: false, supportDirectory: "com.mitchellh.ghostty"),
        KnownTool(id: "claude-app", name: "Claude", bundleIdentifier: "com.anthropic.claudefordesktop", developerTools: false, openOtherApps: true, passWorkDirectory: false, supportDirectory: "Claude"),
        KnownTool(id: "chatgpt", name: "ChatGPT", bundleIdentifier: "com.openai.chat", developerTools: false, openOtherApps: true, passWorkDirectory: false, supportDirectory: "ChatGPT"),
        KnownTool(id: "claude", name: "Claude Code", command: "claude", developerTools: true, openOtherApps: false, passWorkDirectory: true, credentialEnvironment: ["ANTHROPIC_API_KEY"]),
        KnownTool(id: "codex", name: "Codex", command: "codex", developerTools: true, openOtherApps: false, passWorkDirectory: true, credentialEnvironment: ["OPENAI_API_KEY"]),
        KnownTool(id: "gemini", name: "Gemini CLI", command: "gemini", developerTools: true, openOtherApps: false, passWorkDirectory: true, credentialEnvironment: ["GEMINI_API_KEY", "GOOGLE_API_KEY"]),
        KnownTool(id: "copilot", name: "GitHub Copilot CLI", command: "copilot", developerTools: true, openOtherApps: false, passWorkDirectory: true),
        KnownTool(id: "opencode", name: "opencode", command: "opencode", developerTools: true, openOtherApps: false, passWorkDirectory: true),
        KnownTool(id: "cursor-cli", name: "Cursor CLI", command: "agent", developerTools: true, openOtherApps: false, passWorkDirectory: true),
        KnownTool(id: "amp", name: "Amp", command: "amp", developerTools: true, openOtherApps: false, passWorkDirectory: true),
        KnownTool(id: "aider", name: "Aider", command: "aider", developerTools: true, openOtherApps: false, passWorkDirectory: true, credentialEnvironment: ["OPENAI_API_KEY"]),
        KnownTool(id: "crush", name: "Crush", command: "crush", developerTools: true, openOtherApps: false, passWorkDirectory: true),
        KnownTool(id: "goose", name: "Goose", command: "goose", developerTools: true, openOtherApps: false, passWorkDirectory: true),
        KnownTool(id: "droid", name: "Factory Droid", command: "droid", developerTools: true, openOtherApps: false, passWorkDirectory: true),
        KnownTool(id: "qwen", name: "Qwen Code", command: "qwen", developerTools: true, openOtherApps: false, passWorkDirectory: true),
        KnownTool(id: "pi", name: "Pi", command: "pi", developerTools: true, openOtherApps: false, passWorkDirectory: true),
    ]

    public static func tool(id: String) -> KnownTool? {
        tools.first { $0.id == id }
    }

    public static func tool(bundleIdentifier: String) -> KnownTool? {
        tools.first { $0.bundleIdentifier == bundleIdentifier }
    }

    public static func tool(command: String) -> KnownTool? {
        tools.first { $0.command == command }
    }

    public static func application(bundleIdentifier: String, displayName: String) -> KnownTool? {
        tool(bundleIdentifier: bundleIdentifier)
    }

    public static func librarySupportPath(home: String, tool: KnownTool) -> String? {
        guard let support = tool.supportDirectory else { return nil }
        if support.hasPrefix("Developer/") {
            return joinPath(home, "Library/\(support)")
        }
        return joinPath(home, "Library/Application Support/\(support)")
    }
}

public let protectedDotDirectories = [
    ".Trash", ".ssh", ".gnupg", ".docker", ".zsh_sessions", ".cargo", ".gradle", ".gem",
    ".aws", ".azure", ".azd", ".kube", ".config/gcloud", ".config/gh",
]

public let protectedHomeFiles = [
    ".zsh_history", ".bash_history", ".sh_history", ".node_repl_history", ".python_history",
    ".netrc", ".git-credentials", ".npmrc", ".pypirc", ".extra",
]

public let shellInitFiles = [
    ".zshrc", ".zprofile", ".zshenv", ".zlogin", ".zlogout",
    ".bashrc", ".bash_profile", ".bash_login", ".profile",
    ".config/fish/config.fish",
]

public let protectedLibraryDirectories = [
    "Accounts", "Calendars", "CallServices", "CloudStorage", "Contacts", "Cookies",
    "Finance", "FinanceBackup", "Google", "HomeKit", "IdentityServices", "Mail",
    "Messages", "Mobile Documents", "News", "Passes", "PersonalizationPortrait",
    "Photos", "Safari", "SafariSafeBrowsing", "Sharing", "Suggestions", "Thunderbird",
    "WebKit", "com.apple.appleaccountd", "com.apple.iTunesCloud",
    "Application Support", "Application Scripts", "Input Methods", "Keyboard Layouts",
    "LaunchAgents", "LaunchDaemons",
]

public let protectedContainerPatterns = [
    "com.bitwarden.*", "com.agilebits.*", "com.1password.*", "com.moneymoney-app.*",
]

public func builtinProtectedPaths(home: String, tree: FileSnapshot, developerTools: Bool, docker: Bool) -> [MarkedPath] {
    let home = normalizePath(home)
    var paths: [MarkedPath] = []
    for name in protectedDotDirectories {
        if docker && name == ".docker" { continue }
        paths.append(MarkedPath(path: joinPath(home, name), isDirectory: true))
    }
    for name in protectedHomeFiles {
        paths.append(MarkedPath(path: joinPath(home, name), isDirectory: false))
    }
    for name in protectedLibraryDirectories {
        paths.append(MarkedPath(path: joinPath(joinPath(home, "Library"), name), isDirectory: true))
    }
    for folder in ["Containers", "Group Containers"] {
        let base = joinPath(joinPath(home, "Library"), folder)
        for name in tree.children(of: base) {
            guard protectedContainerPatterns.contains(where: { globMatch($0, name) }) else { continue }
            paths.append(MarkedPath(path: joinPath(base, name), isDirectory: true))
        }
    }
    if !developerTools {
        for path in ["/opt/homebrew", "/usr/local/Homebrew", "/usr/local/Cellar"] {
            paths.append(MarkedPath(path: path, isDirectory: true))
        }
        for name in [".nvm", ".pyenv", ".rbenv", ".bun", ".deno", ".rustup", ".sdkman", ".local/share/mise"] {
            paths.append(MarkedPath(path: joinPath(home, name), isDirectory: true))
        }
        paths.append(MarkedPath(path: joinPath(home, ".gitconfig"), isDirectory: false))
    }
    return paths
}

public func entitlementsDeclareAppSandbox(_ text: String) -> Bool {
    text.contains("com.apple.security.app-sandbox")
}
