import XCTest
@testable import BXCore

final class PolicyTests: XCTestCase {
    let home = "/Users/me"

    func tree(directories: [String], files: [String] = []) -> FileSnapshot {
        FileSnapshot(directories: Set(directories), files: Set(files))
    }

    func homeTree(extraDirectories: [String] = [], extraFiles: [String] = []) -> FileSnapshot {
        var directories = [
            home, "\(home)/Documents", "\(home)/Desktop", "\(home)/Downloads",
            "\(home)/work", "\(home)/work/proj", "\(home)/work/other",
            "\(home)/Library", "\(home)/Library/Mail", "\(home)/Library/Caches",
            "\(home)/Library/Preferences", "\(home)/Library/Application Support",
            "\(home)/Library/Application Support/Code", "\(home)/Library/Application Support/Slack",
            "\(home)/.ssh", "\(home)/.config", "\(home)/.config/gh", "\(home)/.config/git",
        ]
        directories.append(contentsOf: extraDirectories)
        var files = ["\(home)/.zshrc", "\(home)/.gitconfig", "\(home)/.ssh/config", "\(home)/.ssh/id_ed25519"]
        files.append(contentsOf: extraFiles)
        return tree(directories: directories, files: files)
    }

    func request(
        work: [String] = ["/Users/me/work/proj"],
        rules: [RuleFile] = [],
        tree: FileSnapshot? = nil,
        developerTools: Bool = true,
        network: NetworkAccess = .full,
        openOtherApps: Bool = true,
        sshAgent: Bool = false,
        docker: Bool = false,
        environment: [String: String] = ["USER": "me", "GITHUB_TOKEN": "secret", "ANTHROPIC_API_KEY": "key", "SSH_AUTH_SOCK": "/tmp/ssh-agent.sock"],
        credentialNames: [String] = [],
        support: [String] = [],
        selfProtected: [String] = [],
        otherUsers: [String] = ["/Users/other"],
        volumes: Bool = true
    ) -> PolicyRequest {
        PolicyRequest(
            home: home,
            workDirectories: work,
            tree: tree ?? homeTree(),
            ruleFiles: rules,
            network: network,
            developerTools: developerTools,
            openOtherApps: openOtherApps,
            sshAgent: sshAgent,
            docker: docker,
            otherUserHomes: otherUsers,
            volumesPresent: volumes,
            supportDirectories: support,
            environment: environment,
            credentialNames: credentialNames,
            selfProtectedDirectories: selfProtected
        )
    }

    func testProjectIsWritableAndSiblingsAreBlocked() throws {
        let policy = try resolvePolicy(request())
        XCTAssertEqual(accessOf("\(home)/work/proj", policy: policy), .readWrite)
        XCTAssertEqual(accessOf("\(home)/work/proj/src/main.swift", policy: policy), .readWrite)
        XCTAssertEqual(accessOf("\(home)/work/other", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/Documents", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/Desktop", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/.ssh", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/.ssh/id_ed25519", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/Library/Mail", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/.zshrc", policy: policy), .readOnly)
        XCTAssertEqual(accessOf("/opt/homebrew", policy: policy), nil)
        XCTAssertTrue(policy.profile.contains("(subpath \"\(home)/Documents\")"))
        XCTAssertTrue(policy.profile.contains("(literal \"\(home)/.zshrc\")"))
        XCTAssertFalse(policy.profile.contains("(deny network*)"))
        XCTAssertTrue(policy.blocked.contains("/Users/other"))
        XCTAssertTrue(policy.blocked.contains("/Volumes"))
    }

    func testGlobalIgnoreDeniesSecretsAndCanReopenSSH() throws {
        let rules = [
            RuleFile(
                label: "~/.bxignore",
                text: "secrets/\nRW: ~/.ssh\n",
                baseDirectory: home,
                canOpenOutsideProject: true,
                canPassEnvironment: true,
                homeAndProjects: true
            )
        ]
        let directories = [
            home, "\(home)/work", "\(home)/work/proj", "\(home)/work/proj/secrets",
            "\(home)/secrets", "\(home)/.ssh",
        ]
        let tree = tree(directories: directories, files: ["\(home)/.zshrc", "\(home)/work/proj/secrets/key"])
        let policy = try resolvePolicy(request(rules: rules, tree: tree, otherUsers: [], volumes: false))
        XCTAssertEqual(accessOf("\(home)/secrets", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/work/proj/secrets", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/work/proj/src", policy: policy), .readWrite)
        XCTAssertEqual(accessOf("\(home)/.ssh", policy: policy), .readWrite)
        XCTAssertTrue(policy.warnings.contains { $0.contains("\(home)/.ssh") })
    }

    func testProjectFileCannotOpenHome() throws {
        let rules = [
            RuleFile(
                label: "\(home)/work/proj/.bxignore",
                text: "RW: ~/.ssh\nRO: vendor/\n*.pem\n",
                baseDirectory: "\(home)/work/proj",
                canOpenOutsideProject: false,
                canPassEnvironment: false,
                projectDirectory: "\(home)/work/proj"
            )
        ]
        let tree = homeTree(extraDirectories: ["\(home)/work/proj/vendor"], extraFiles: ["\(home)/work/proj/keys/a.pem"])
        let policy = try resolvePolicy(request(rules: rules, tree: tree))
        XCTAssertEqual(accessOf("\(home)/.ssh", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/work/proj/vendor", policy: policy), .readOnly)
        XCTAssertEqual(accessOf("\(home)/work/proj/keys/a.pem", policy: policy), .blocked)
    }

    func testLastEnvironmentRuleWinsAndClaudeKeepsItsKey() throws {
        let rules = [
            RuleFile(
                label: "~/.bxignore",
                text: "$AWS_*\n!$ANTHROPIC_API_KEY\n",
                baseDirectory: home,
                canOpenOutsideProject: true,
                canPassEnvironment: true,
                homeAndProjects: true
            ),
            RuleFile(
                label: "project",
                text: "!$GITHUB_TOKEN\n$ANTHROPIC_API_KEY\n",
                baseDirectory: "\(home)/work/proj",
                canOpenOutsideProject: false,
                canPassEnvironment: false,
                projectDirectory: "\(home)/work/proj"
            ),
        ]
        let environment = ["AWS_SECRET_ACCESS_KEY": "x", "AWS_REGION": "us", "ANTHROPIC_API_KEY": "k", "GITHUB_TOKEN": "g", "USER": "me"]
        let policy = try resolvePolicy(request(rules: rules, environment: environment, credentialNames: ["ANTHROPIC_API_KEY"]))
        func decision(_ name: String) -> EnvironmentDecision? {
            policy.environment.first { $0.name == name }
        }
        XCTAssertEqual(decision("AWS_SECRET_ACCESS_KEY")?.passed, false)
        XCTAssertEqual(decision("AWS_REGION")?.passed, false)
        XCTAssertEqual(decision("GITHUB_TOKEN")?.passed, false)
        XCTAssertEqual(decision("ANTHROPIC_API_KEY")?.passed, false)
        XCTAssertEqual(decision("USER")?.passed, true)
    }

    func testProjectFileCannotRelaxEarlierPathRules() throws {
        let project = "\(home)/work/proj"
        let rules = [
            RuleFile(
                label: "launcher",
                text: "\(project)/private\nRO: \(project)/reference\n",
                baseDirectory: home,
                canOpenOutsideProject: true,
                canPassEnvironment: true
            ),
            RuleFile(
                label: "\(project)/.bxignore",
                text: "RW: private\nRW: reference\nexception\n!exception\n",
                baseDirectory: project,
                canOpenOutsideProject: false,
                canPassEnvironment: false,
                projectDirectory: project
            ),
        ]
        let tree = homeTree(extraDirectories: ["\(project)/private", "\(project)/reference", "\(project)/exception"])
        let policy = try resolvePolicy(request(rules: rules, tree: tree))
        XCTAssertEqual(accessOf("\(project)/private", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(project)/reference", policy: policy), .readOnly)
        XCTAssertEqual(accessOf("\(project)/exception", policy: policy), .readWrite)
    }

    func testNetworkAndOpen() throws {
        let local = try resolvePolicy(request(network: .localhost, openOtherApps: false))
        XCTAssertTrue(local.profile.contains("(deny network*)"))
        XCTAssertTrue(local.profile.contains("127.0.0.1"))
        XCTAssertTrue(local.profile.contains("(literal \"/usr/bin/open\")"))
        let none = try resolvePolicy(request(network: .none))
        XCTAssertTrue(none.profile.contains("(deny network*)"))
        XCTAssertFalse(none.profile.contains("127.0.0.1"))
    }

    func testDeveloperToolsOffBlocksHomebrewAndGitConfig() throws {
        let policy = try resolvePolicy(request(developerTools: false))
        XCTAssertEqual(accessOf("/opt/homebrew", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/.gitconfig", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/.config/gh", policy: policy), .blocked)
    }

    func testDeveloperToolsLeaveConfigOpenExceptCloudLogins() throws {
        let policy = try resolvePolicy(request(developerTools: true))
        XCTAssertEqual(accessOf("\(home)/.config/git", policy: policy), .readWrite)
        XCTAssertEqual(accessOf("\(home)/.config/gh", policy: policy), .blocked)
        XCTAssertEqual(accessOf("\(home)/.gitconfig", policy: policy), .readOnly)
        XCTAssertEqual(accessOf("\(home)/Library/Caches", policy: policy), .readWrite)
        XCTAssertEqual(accessOf("\(home)/Library/Application Support/Slack", policy: policy), .blocked)
    }

    func testDockerSwitch() throws {
        let off = try resolvePolicy(request(docker: false))
        XCTAssertEqual(accessOf("\(home)/.docker", policy: off), .blocked)
        let on = try resolvePolicy(request(docker: true, environment: ["DOCKER_HOST": "unix:///var/run/docker.sock", "USER": "me"]))
        XCTAssertEqual(accessOf("\(home)/.docker", policy: on), nil)
        XCTAssertEqual(on.environment.first { $0.name == "DOCKER_HOST" }?.passed, true)
        let held = try resolvePolicy(request(docker: false, environment: ["DOCKER_HOST": "tcp://1", "USER": "me"]))
        XCTAssertEqual(held.environment.first { $0.name == "DOCKER_HOST" }?.passed, false)
    }

    func testSSHAgentKeepsKeysHidden() throws {
        let off = try resolvePolicy(request(sshAgent: false))
        XCTAssertEqual(accessOf("\(home)/.ssh", policy: off), .blocked)
        XCTAssertEqual(off.environment.first { $0.name == "SSH_AUTH_SOCK" }?.passed, false)
        XCTAssertTrue(off.blocked.contains("/tmp/ssh-agent.sock"))
        let on = try resolvePolicy(request(sshAgent: true))
        XCTAssertEqual(accessOf("\(home)/.ssh", policy: on), .blocked)
        XCTAssertEqual(on.environment.first { $0.name == "SSH_AUTH_SOCK" }?.passed, true)
    }

    func testSelfProtectedProjectRefusesAndNestedDirectoryIsBlocked() throws {
        XCTAssertThrowsError(try resolvePolicy(request(selfProtected: ["\(home)/work/proj"]))) { error in
            XCTAssertEqual(error as? PolicyError, .selfProtected("\(home)/work/proj"))
        }
        let secrets = "\(home)/work/proj/secrets"
        let ignore = "\(secrets)/.bxignore"
        var nested = request(
            tree: homeTree(extraDirectories: [secrets], extraFiles: [ignore]),
            selfProtected: [secrets]
        )
        nested.ruleFilePaths = [ignore]
        let policy = try resolvePolicy(nested)
        XCTAssertEqual(accessOf(secrets, policy: policy), .blocked)
        XCTAssertTrue(policy.profile.contains("(subpath \"\(secrets)\")"))
        XCTAssertEqual(accessOf("\(home)/work/proj", policy: policy), .readWrite)
    }

    func testWorkDirectoryDoesNotAddAProfileLine() throws {
        let path = "\(home)/work/multi\nline"
        let policy = try resolvePolicy(request(work: [path]))
        XCTAssertFalse(policy.profile.contains(path))
    }

    func testProfileEscapesQuotes() throws {
        let tree = tree(directories: [home, "\(home)/we\"ird"], files: [])
        let policy = try resolvePolicy(request(work: [], tree: tree, otherUsers: [], volumes: false))
        XCTAssertTrue(policy.profile.contains(#"(subpath "/Users/me/we\"ird")"#))
    }

    func testSupportDirectoryIsWritable() throws {
        let policy = try resolvePolicy(request(support: ["\(home)/Library/Application Support/Code"]))
        XCTAssertEqual(accessOf("\(home)/Library/Application Support/Code", policy: policy), .readWrite)
        XCTAssertEqual(accessOf("\(home)/Library/Application Support/Code/User/settings.json", policy: policy), .readWrite)
        XCTAssertEqual(accessOf("\(home)/Library/Application Support/Slack", policy: policy), .blocked)
        XCTAssertFalse(policy.profile.contains("(subpath \"\(home)/Library/Application Support\")"))
        XCTAssertTrue(policy.profile.contains("(subpath \"\(home)/Library/Application Support/Slack\")"))
    }

    func testAccessOfMatchesRootAncestor() {
        let policy = ResolvedPolicy(
            readWrite: [],
            readOnly: ["/"],
            blocked: [],
            warnings: [],
            environment: [],
            profile: "",
            network: .full,
            openOtherApps: true
        )
        XCTAssertEqual(accessOf("/Users/me/work", policy: policy), .readOnly)
    }

    func testRootRuleCoversDescendants() throws {
        let rules = [
            RuleFile(
                label: "launcher",
                text: "RO: /\n",
                baseDirectory: home,
                canOpenOutsideProject: true,
                canPassEnvironment: true
            )
        ]
        let policy = try resolvePolicy(request(work: [], rules: rules, otherUsers: [], volumes: false))
        XCTAssertEqual(accessOf("/tmp/file", policy: policy), .readOnly)
        XCTAssertTrue(policy.profile.contains(#"(subpath "/")"#))
    }

    func testAbsoluteDirectoryGlobIsAnchoredAndMatchesOnlyDirectories() {
        let tree = tree(
            directories: ["/cache-root", "\(home)/cache-dir", "\(home)/nested/cache-nested"],
            files: ["/cache-file", "\(home)/cache-file"]
        )
        let rules = [RuleFile(
            label: "launcher",
            text: "/cache-*/\r\n~/cache-*/\r\n",
            baseDirectory: home,
            canOpenOutsideProject: true,
            canPassEnvironment: true
        )]
        let compiled = compileRules(rules, home: home, workDirectories: [], tree: tree)
        XCTAssertEqual(Set(compiled.paths.map(\.path)), ["/cache-root", "\(home)/cache-dir"])
        XCTAssertTrue(ruleTextSelfProtects("# comment\r\n.\r\n"))
    }
}
