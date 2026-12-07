import Foundation

public struct PreparedLaunch: Equatable, Sendable {
    public var policy: ResolvedPolicy
    public var arguments: [String]
    public var currentDirectory: String?
    public var environment: [String: String]
    public var removedEnvironment: [String]
}

public func prepareLaunch(
    launcher: Launcher,
    home: String,
    invocationDirectory: String?,
    scan: WorkspaceScan,
    globalIgnore: String,
    launcherIgnore: String,
    environment: [String: String],
    executable: String,
    electron: Bool
) throws -> PreparedLaunch {
    if let marker = sandboxNestingMarker(environment) {
        throw PolicyError.alreadySandboxed(marker)
    }
    let home = normalizePath(home)
    let project = activeProject(launcher: launcher, invocationDirectory: invocationDirectory, home: home)
    var ruleFiles: [RuleFile] = []
    if !globalIgnore.isEmpty {
        ruleFiles.append(
            RuleFile(
                label: "~/.bxignore",
                text: globalIgnore,
                baseDirectory: home,
                canOpenOutsideProject: true,
                canPassEnvironment: true,
                homeAndProjects: true
            )
        )
    }
    if !launcherIgnore.isEmpty {
        ruleFiles.append(
            RuleFile(
                label: "launcher",
                text: launcherIgnore,
                baseDirectory: home,
                canOpenOutsideProject: true,
                canPassEnvironment: true
            )
        )
    }
    ruleFiles.append(contentsOf: scan.projectRuleFiles)

    let work = launchWorkDirectories(launcher: launcher, invocationDirectory: invocationDirectory, home: home)
    let extra = pathArguments(launcher.extraArguments, home: home)
    let support = launcher.subject.knownTool.flatMap { Catalog.librarySupportPath(home: home, tool: $0) }
    let preference = launcher.subject.bundleIdentifier.map {
        joinPath(home, "Library/Preferences/\($0).plist")
    }
    var rulePaths = [BXPaths.globalRule(home: home), BXPaths.launcherRule(home: home, id: launcher.id)]
    rulePaths.append(contentsOf: scan.projectRuleFiles.map(\.label))

    let request = PolicyRequest(
        home: home,
        workDirectories: work,
        extraReadWrite: extra,
        tree: scan.tree,
        ruleFiles: ruleFiles,
        network: launcher.network,
        developerTools: launcher.developerTools,
        openOtherApps: launcher.openOtherApps,
        sshAgent: launcher.sshAgent,
        docker: launcher.docker,
        otherUserHomes: scan.otherUserHomes,
        volumesPresent: scan.volumesPresent,
        supportDirectories: support.map { [$0] } ?? [],
        preferenceFile: preference,
        environment: environment,
        credentialNames: launcher.subject.knownTool?.credentialEnvironment ?? [],
        ruleFilePaths: rulePaths,
        selfProtectedDirectories: scan.selfProtectedDirectories
    )
    let policy = try resolvePolicy(request)
    let removed = policy.environment.filter { !$0.passed }.map(\.name)
    var kept = environment
    for name in removed { kept.removeValue(forKey: name) }
    kept["BX_SANDBOX"] = "1"
    let passWork = launcher.subject.knownTool?.passWorkDirectory ?? (launcher.subject.command != nil)
    return PreparedLaunch(
        policy: policy,
        arguments: commandArguments(
            extra: launcher.extraArguments,
            workDirectory: project,
            passWorkDirectory: passWork,
            electron: electron
        ),
        currentDirectory: project,
        environment: kept,
        removedEnvironment: removed.sorted()
    )
}

public func launchWorkDirectories(launcher: Launcher, invocationDirectory: String?, home: String) -> [String] {
    let primary = activeProject(launcher: launcher, invocationDirectory: invocationDirectory, home: home)
    let folders = (primary.map { [$0] } ?? []) + launcher.extraFolders.map {
        normalizePath(expandingTilde($0, home: home))
    }
    var seen: Set<String> = []
    return folders.filter { seen.insert($0).inserted }
}

public func activeProject(launcher: Launcher, invocationDirectory: String?, home: String) -> String? {
    if launcher.useInvocationFolder, let invocationDirectory, !invocationDirectory.isEmpty {
        return normalizePath(expandingTilde(invocationDirectory, home: home))
    }
    return launcher.projectFolder.map { normalizePath(expandingTilde($0, home: home)) }
}
