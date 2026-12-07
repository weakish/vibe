import XCTest
@testable import BXCore

final class LauncherTests: XCTestCase {
    func testAliasStaysWhenTheNameChanges() {
        let launcher = makeLauncher(
            subject: .application(bundleIdentifier: "com.microsoft.VSCode", displayName: "Visual Studio Code"),
            projectFolder: "/Users/me/work/proj",
            takenAliases: ["visual-studio-code-proj"]
        )
        XCTAssertEqual(launcher.alias, "visual-studio-code-proj-2")
        XCTAssertEqual(launcher.developerTools, true)
        XCTAssertFalse(launcher.nameEdited)
        let renamed = renaming(launcher, to: "Payments")
        XCTAssertEqual(renamed.alias, launcher.alias)
        XCTAssertTrue(renamed.nameEdited)
        XCTAssertEqual(aliasBase(from: "Claude — api"), "claude-api")
    }

    func testCommandLauncherDoesNotOpenOtherApps() {
        let launcher = makeLauncher(
            subject: .command(executable: "claude", displayName: "Claude Code"),
            projectFolder: nil,
            takenAliases: []
        )
        XCTAssertFalse(launcher.openOtherApps)
        XCTAssertEqual(launcher.alias, "claude-code")
        XCTAssertEqual(Catalog.tool(command: "claude")?.credentialEnvironment, ["ANTHROPIC_API_KEY"])
    }

    func testElectronArgumentsAndPathArguments() {
        XCTAssertEqual(
            commandArguments(extra: ["--wait"], workDirectory: "/work", passWorkDirectory: true, electron: true),
            ["--no-sandbox", "--wait", "/work"]
        )
        XCTAssertEqual(
            commandArguments(extra: ["--no-sandbox"], workDirectory: "/work", passWorkDirectory: false, electron: true),
            ["--no-sandbox"]
        )
        let paths = pathArguments(["--flag", "~/work/proj", "/tmp/file"], home: "/Users/me")
        XCTAssertEqual(paths.map(\.path), ["/Users/me/work/proj", "/tmp/file"])
    }

    func testCLIParsing() {
        XCTAssertEqual(parseCLI(["bx"]), .openApp)
        XCTAssertEqual(parseCLI(["bx", "list"]), .list)
        XCTAssertEqual(parseCLI(["bx", "dry", "proj", "--env"]), .dry(alias: "proj", rules: false, environment: true))
        XCTAssertEqual(
            parseCLI(["bx", "run", "proj", "/work", "--", "--wait"]),
            .run(alias: "proj", folders: ["/work"], arguments: ["--wait"])
        )
        XCTAssertEqual(parseCLI(["bx", "create-launcher", "claude", "/work"]), .create(subject: "claude", folder: "/work"))
        XCTAssertEqual(parseCLI(["bx", "proj"]), .alias("proj", folders: []))
        XCTAssertEqual(parseCLI(["bx", "--help"]), .help)
    }

    func testRuleEditsRoundTripTheSamePath() {
        let text = upsertPathRule(text: "# notes\n", path: "/Users/me/work/shared", home: "/Users/me", edit: .readWrite)
        XCTAssertTrue(text.contains("RW: ~/work/shared"))
        let replaced = upsertPathRule(text: text, path: "/Users/me/work/shared", home: "/Users/me", edit: .readOnly)
        XCTAssertFalse(replaced.contains("RW:"))
        XCTAssertTrue(replaced.contains("RO: ~/work/shared"))
        let cleared = upsertPathRule(text: replaced, path: "/Users/me/work/shared", home: "/Users/me", edit: .clear)
        XCTAssertFalse(cleared.contains("shared"))
        let held = upsertEnvironmentRule(text: "", name: "AWS_SECRET_ACCESS_KEY", pass: false, clear: false)
        XCTAssertEqual(held, "$AWS_SECRET_ACCESS_KEY\n")
    }

    func testStoreRoundTripKeepsPermissions() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("bx-store-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let home = root.appendingPathComponent("home").path
        let launcher = makeLauncher(
            subject: .command(executable: "pi", displayName: "Pi"),
            projectFolder: home + "/proj",
            takenAliases: [],
            id: "pi-1"
        )
        var state = AppState.empty()
        state.launchers = [launcher]
        let path = BXPaths.stateFile(home: home)
        try StateStore.save(state, to: path)
        let loaded = try StateStore.load(from: path)
        XCTAssertEqual(loaded, state)
        let mode = try FileManager.default.attributesOfItem(atPath: path)[.posixPermissions] as? NSNumber
        XCTAssertEqual(mode?.uint16Value, 0o600)
        var unsafe = state
        unsafe.launchers[0].id = "../escape"
        XCTAssertThrowsError(try StateStore.save(unsafe, to: path))
    }

    func testScanFindsNestedIgnoreAndRefusesSelfProtectedRoot() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("bx-scan-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let home = root.appendingPathComponent("home", isDirectory: true)
        let project = home.appendingPathComponent("work/proj", isDirectory: true)
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: home.appendingPathComponent("Documents"), withIntermediateDirectories: true)
        let nested = project.appendingPathComponent("api", isDirectory: true)
        try FileManager.default.createDirectory(at: nested, withIntermediateDirectories: true)
        try Data("*.pem\r\n.env\r\n".utf8).write(to: nested.appendingPathComponent(".bxignore"))
        try Data("token".utf8).write(to: nested.appendingPathComponent("secret.pem"))
        let hiddenFile = nested.appendingPathComponent(".env")
        try Data().write(to: hiddenFile)
        let users = root.appendingPathComponent("Users", isDirectory: true)
        try FileManager.default.createDirectory(at: users.appendingPathComponent("other"), withIntermediateDirectories: true)
        let scan = scanWorkspace(home: home.path, workDirectories: [project.path], usersRoot: users.path)
        let compiled = compileRules(scan.projectRuleFiles, home: home.path, workDirectories: [project.path], tree: scan.tree)
        XCTAssertTrue(compiled.paths.contains { $0.path == hiddenFile.path && $0.decision == .blocked })
        XCTAssertEqual(scan.projectRuleFiles.count, 1)
        XCTAssertTrue(scan.tree.isDirectory(home.appendingPathComponent("Documents").path))
        XCTAssertTrue(scan.otherUserHomes.contains(users.appendingPathComponent("other").path))

        try Data("/\n".utf8).write(to: project.appendingPathComponent(".bxignore"))
        let protected = scanWorkspace(home: home.path, workDirectories: [project.path], usersRoot: users.path)
        XCTAssertTrue(protected.selfProtectedDirectories.contains(project.path))
        let launcher = makeLauncher(
            subject: .command(executable: "pi", displayName: "Pi"),
            projectFolder: project.path,
            takenAliases: [],
            id: "pi-1"
        )
        XCTAssertThrowsError(
            try prepareLaunch(
                launcher: launcher,
                home: home.path,
                invocationDirectory: nil,
                scan: protected,
                globalIgnore: "",
                launcherIgnore: "",
                environment: [:],
                executable: "/usr/bin/pi",
                electron: false
            )
        )
    }

    func testPrepareLaunchPassesTheToolKeyAndStripsTheToken() throws {
        let home = "/Users/me"
        let launcher = makeLauncher(
            subject: .command(executable: "claude", displayName: "Claude Code"),
            projectFolder: "\(home)/work/proj",
            takenAliases: [],
            id: "claude-1"
        )
        let scan = WorkspaceScan(
            tree: FileSnapshot(
                directories: [home, "\(home)/work", "\(home)/work/proj", "\(home)/Documents", "\(home)/.ssh"],
                files: ["\(home)/.zshrc"]
            ),
            projectRuleFiles: [],
            selfProtectedDirectories: [],
            otherUserHomes: [],
            volumesPresent: false
        )
        let prepared = try prepareLaunch(
            launcher: launcher,
            home: home,
            invocationDirectory: nil,
            scan: scan,
            globalIgnore: "",
            launcherIgnore: "",
            environment: ["ANTHROPIC_API_KEY": "k", "GITHUB_TOKEN": "g", "USER": "me"],
            executable: "/usr/local/bin/claude",
            electron: false
        )
        XCTAssertEqual(prepared.environment["ANTHROPIC_API_KEY"], "k")
        XCTAssertNil(prepared.environment["GITHUB_TOKEN"])
        XCTAssertEqual(prepared.environment["BX_SANDBOX"], "1")
        XCTAssertEqual(prepared.currentDirectory, "\(home)/work/proj")
        XCTAssertEqual(prepared.arguments, ["\(home)/work/proj"])
        XCTAssertTrue(prepared.policy.profile.contains("(allow default)"))
        XCTAssertThrowsError(
            try prepareLaunch(
                launcher: launcher,
                home: home,
                invocationDirectory: nil,
                scan: scan,
                globalIgnore: "",
                launcherIgnore: "",
                environment: ["BX_SANDBOX": "1"],
                executable: "/usr/local/bin/claude",
                electron: false
            )
        )
    }

    func testSecondaryFolderRulesAndAncestorProtection() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("bx-work-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = root.appendingPathComponent("first")
        let secondary = root.appendingPathComponent("parent/second")
        for folder in [primary, secondary] {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        let held = secondary.appendingPathComponent("private.txt")
        XCTAssertTrue(FileManager.default.createFile(atPath: held.path, contents: Data()))
        try Data("private.txt\n".utf8).write(to: secondary.appendingPathComponent(".bxignore"))

        let launcher = makeLauncher(
            subject: .command(executable: "pi", displayName: "Pi"),
            projectFolder: primary.path,
            extraFolders: [secondary.path, primary.path],
            takenAliases: []
        )
        let work = launchWorkDirectories(launcher: launcher, invocationDirectory: nil, home: root.path)
        XCTAssertEqual(work, [primary.path, secondary.path])
        func prepare() throws -> PreparedLaunch {
            try prepareLaunch(
                launcher: launcher,
                home: root.path,
                invocationDirectory: nil,
                scan: scanWorkspace(home: root.path, workDirectories: work),
                globalIgnore: "",
                launcherIgnore: "",
                environment: [:],
                executable: "/usr/bin/pi",
                electron: false
            )
        }
        let prepared = try prepare()
        XCTAssertEqual(prepared.currentDirectory, primary.path)
        XCTAssertEqual(accessOf(held.path, policy: prepared.policy), .blocked)

        try Data().write(to: secondary.deletingLastPathComponent().appendingPathComponent(".bxprotect"))
        XCTAssertThrowsError(try prepare()) { error in
            XCTAssertEqual(error as? PolicyError, .selfProtected(secondary.path))
        }
    }

    func testEntitlementProbe() {
        XCTAssertTrue(entitlementsDeclareAppSandbox("<key>com.apple.security.app-sandbox</key><true/>"))
        XCTAssertFalse(entitlementsDeclareAppSandbox("<key>com.apple.security.network.client</key>"))
    }

    func testGlobAndIgnorePatterns() {
        XCTAssertTrue(globMatch("*.pem", "a.pem"))
        XCTAssertFalse(globMatch("*.pem", "dir/a.pem"))
        XCTAssertTrue(ignoreMatches(pattern: "*.pem", relativePath: "keys/a.pem", isDirectory: false))
        XCTAssertTrue(ignoreMatches(pattern: "secrets/", relativePath: "services/secrets", isDirectory: true))
        XCTAssertFalse(ignoreMatches(pattern: "secrets/", relativePath: "services/secrets", isDirectory: false))
        XCTAssertTrue(ignoreMatches(pattern: "/.env", relativePath: ".env", isDirectory: false))
        XCTAssertFalse(ignoreMatches(pattern: "/.env", relativePath: "pkg/.env", isDirectory: false))
        XCTAssertTrue(ignoreMatches(pattern: "config/secrets", relativePath: "config/secrets", isDirectory: true))
        XCTAssertFalse(ignoreMatches(pattern: "config/secrets", relativePath: "other/config/secrets", isDirectory: true))
    }
}
