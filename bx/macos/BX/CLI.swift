import BXCore
import Foundation

enum CLI {
    static func run(_ request: CLIRequest) -> Int32 {
        switch request {
        case .openApp:
            return 0
        case .help:
            print(cliHelp)
            return 0
        case .list:
            return list()
        case .dry(let alias, let rules, let environment):
            return dry(alias: alias, rules: rules, environment: environment)
        case .run(let alias, let folders, let arguments):
            return launch(alias: alias, folders: folders, extraArguments: arguments)
        case .create(let subject, let folder):
            return create(subject: subject, folder: folder)
        case .alias(let alias, let folders):
            return launch(alias: alias, folders: folders, extraArguments: [])
        }
    }

    private static func list() -> Int32 {
        guard let state = load() else { return 1 }
        for launcher in state.launchers {
            print("\(launcher.alias)\t\(launcher.id)\t\(launcher.name)")
        }
        return 0
    }

    private static func dry(alias: String, rules: Bool, environment: Bool) -> Int32 {
        guard let state = load(), let launcher = launcher(alias, in: state) else { return 1 }
        do {
            let executable = try MacLaunch.resolve(launcher.subject)
            let prepared = try MacLaunch.prepare(
                launcher: launcher,
                home: MacLaunch.home(),
                invocationDirectory: FileManager.default.currentDirectoryPath,
                executable: executable.path,
                electron: executable.electron
            )
            if environment {
                print(environmentText(prepared.policy), terminator: "")
            } else if rules {
                print(prepared.policy.profile, terminator: "")
            } else {
                print(dryText(prepared.policy), terminator: "")
            }
            return 0
        } catch {
            fputs("\(error.localizedDescription)\n", stderr)
            return 1
        }
    }

    private static func launch(alias: String, folders: [String], extraArguments: [String]) -> Int32 {
        guard var state = load(), var launcher = launcher(alias, in: state) else { return 1 }
        if let folder = folders.first {
            let home = MacLaunch.home()
            launcher.projectFolder = normalizePath(expandingTilde(folder, home: home))
            launcher.extraFolders.append(contentsOf: folders.dropFirst().map { normalizePath(expandingTilde($0, home: home)) })
            launcher.useInvocationFolder = false
        }
        launcher.extraArguments.append(contentsOf: extraArguments)
        do {
            let executable = try MacLaunch.resolve(launcher.subject)
            let home = MacLaunch.home()
            let prepared = try MacLaunch.prepare(
                launcher: launcher,
                home: home,
                invocationDirectory: FileManager.default.currentDirectoryPath,
                executable: executable.path,
                electron: executable.electron
            )
            for warning in prepared.policy.warnings {
                fputs("\(warning)\n", stderr)
            }
            if let pid = try MacLaunch.start(
                prepared,
                launcher: launcher,
                home: home,
                executable: executable.path,
                terminalBundleIdentifier: launcher.terminalBundleIdentifier ?? state.terminalBundleIdentifier
            ) {
                state.sessions.append(RunningSession(pid: pid, launcherID: launcher.id, startedAt: Date()))
                try StateStore.save(state, to: BXPaths.stateFile(home: home))
            }
            return 0
        } catch {
            fputs("\(error.localizedDescription)\n", stderr)
            return 1
        }
    }

    private static func create(subject: String, folder: String?) -> Int32 {
        guard var state = load() else { return 1 }
        let home = MacLaunch.home()
        let launchSubject: LaunchSubject
        if let tool = Catalog.tool(command: subject) {
            launchSubject = .command(executable: subject, displayName: tool.name)
        } else if let tool = Catalog.tool(bundleIdentifier: subject) {
            launchSubject = .application(bundleIdentifier: subject, displayName: tool.name)
        } else if subject.contains(".") {
            launchSubject = .application(bundleIdentifier: subject, displayName: subject)
        } else {
            launchSubject = .command(executable: subject, displayName: subject)
        }
        let folderPath = folder.map { normalizePath(expandingTilde($0, home: home)) }
        let launcher = makeLauncher(
            subject: launchSubject,
            projectFolder: folderPath,
            takenAliases: Set(state.launchers.map(\.alias))
        )
        state.launchers.append(launcher)
        do {
            try StateStore.save(state, to: BXPaths.stateFile(home: home))
            let rule = BXPaths.launcherRule(home: home, id: launcher.id)
            if !FileManager.default.fileExists(atPath: rule) {
                let marker = launcher.subject.knownTool?.id ?? "custom"
                try writeTextFile(rule, "# bx:defaults \(marker)\n")
            }
            print(launcher.alias)
            return 0
        } catch {
            fputs("\(error.localizedDescription)\n", stderr)
            return 1
        }
    }

    private static func load() -> AppState? {
        do {
            return try StateStore.load(from: BXPaths.stateFile(home: MacLaunch.home()))
        } catch {
            fputs("\(error.localizedDescription)\n", stderr)
            return nil
        }
    }

    private static func launcher(_ alias: String, in state: AppState) -> Launcher? {
        if let found = state.launchers.first(where: { $0.alias == alias || $0.id == alias }) {
            return found
        }
        fputs("No launcher named \(alias).\n", stderr)
        return nil
    }
}
