import AppKit
import BXCore
import Darwin
import Foundation

enum MacLaunchError: LocalizedError {
    case missingExecutable(String)
    case appSandbox(String)
    case terminalLaunchFailed(String)

    var errorDescription: String? {
        switch self {
        case .missingExecutable(let name):
            return "Could not find \(name)."
        case .appSandbox(let name):
            return "\(name) already has Apple's App Sandbox, so BX will not wrap it in a second one."
        case .terminalLaunchFailed(let bundle):
            return "Could not open the launch command in \(bundle)."
        }
    }
}

struct InstalledApp: Identifiable {
    var url: URL
    var name: String
    var bundleIdentifier: String
    var id: String { bundleIdentifier }
}

struct ResolvedExecutable {
    var path: String
    var electron: Bool
    var bundleURL: URL?
}

enum MacLaunch {
    static func home() -> String {
        FileManager.default.homeDirectoryForCurrentUser.path
    }

    static func resolve(_ subject: LaunchSubject) throws -> ResolvedExecutable {
        switch subject {
        case .command(let executable, let displayName):
            guard let path = which(executable) else { throw MacLaunchError.missingExecutable(displayName) }
            return ResolvedExecutable(path: path, electron: false, bundleURL: nil)
        case .application(let bundleIdentifier, let displayName):
            guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier) else {
                throw MacLaunchError.missingExecutable(displayName)
            }
            guard let executable = mainExecutable(of: url) else {
                throw MacLaunchError.missingExecutable(displayName)
            }
            let entitlements = sandboxEntitlements(of: url)
            if entitlementsDeclareAppSandbox(entitlements) {
                throw MacLaunchError.appSandbox(displayName)
            }
            return ResolvedExecutable(path: executable, electron: isElectron(url), bundleURL: url)
        }
    }

    static func which(_ name: String) -> String? {
        if name.contains("/") {
            return FileManager.default.isExecutableFile(atPath: name) ? name : nil
        }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/which")
        process.arguments = [name]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return nil }
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { return nil }
        let path = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return path.isEmpty ? nil : path
    }

    static func isRunning(bundleIdentifier: String) -> Bool {
        NSWorkspace.shared.runningApplications.contains { $0.bundleIdentifier == bundleIdentifier }
    }

    static func prepare(
        launcher: Launcher,
        home: String,
        invocationDirectory: String?,
        executable: String,
        electron: Bool
    ) throws -> PreparedLaunch {
        let work = launchWorkDirectories(launcher: launcher, invocationDirectory: invocationDirectory, home: home)
        let scan = scanWorkspace(home: home, workDirectories: work)
        return try prepareLaunch(
            launcher: launcher,
            home: home,
            invocationDirectory: invocationDirectory,
            scan: scan,
            globalIgnore: readTextFile(BXPaths.globalRule(home: home)),
            launcherIgnore: readTextFile(BXPaths.launcherRule(home: home, id: launcher.id)),
            environment: ProcessInfo.processInfo.environment,
            executable: executable,
            electron: electron
        )
    }

    /// Starts a GUI app inside `sandbox-exec` and returns its pid.
    /// A command-line tool is handed to Terminal, iTerm2, or Ghostty; that
    /// window is not sandboxed, and the command inside it is.
    static func start(
        _ prepared: PreparedLaunch,
        launcher: Launcher,
        home: String,
        executable: String,
        terminalBundleIdentifier: String?
    ) throws -> Int32? {
        let launchID = "\(launcher.id)-\(UUID().uuidString)"
        let profilePath = BXPaths.profileFile(home: home, id: launchID)
        try writeTextFile(profilePath, prepared.policy.profile)
        do {
            if launcher.subject.command != nil {
                try openInTerminal(
                    prepared,
                    executable: executable,
                    profilePath: profilePath,
                    script: BXPaths.commandScript(home: home, id: launchID),
                    terminalBundleIdentifier: terminalBundleIdentifier ?? launcher.terminalBundleIdentifier
                )
                return nil
            }
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/sandbox-exec")
            process.arguments = ["-f", profilePath, "--", executable] + prepared.arguments
            process.environment = prepared.environment
            process.terminationHandler = { _ in try? FileManager.default.removeItem(atPath: profilePath) }
            if let currentDirectory = prepared.currentDirectory {
                process.currentDirectoryURL = URL(fileURLWithPath: currentDirectory)
            }
            try process.run()
            return process.processIdentifier
        } catch {
            try? FileManager.default.removeItem(atPath: profilePath)
            throw error
        }
    }

    static func end(_ pid: Int32) {
        kill(pid, SIGTERM)
    }

    static func alive(_ pid: Int32) -> Bool {
        kill(pid, 0) == 0
    }

    static func installedApplications() -> [InstalledApp] {
        var found: [InstalledApp] = []
        let home = home()
        var roots = ["/Applications", "/System/Applications", joinPath(home, "Applications")]
        roots.append(contentsOf: roots.map { joinPath($0, "Utilities") })
        for root in roots {
            guard let names = try? FileManager.default.contentsOfDirectory(atPath: root) else { continue }
            for name in names where name.hasSuffix(".app") {
                let url = URL(fileURLWithPath: joinPath(root, name))
                guard let info = bundleInfo(of: url) else { continue }
                found.append(InstalledApp(url: url, name: info.name, bundleIdentifier: info.bundleIdentifier))
            }
        }
        var seen: Set<String> = []
        return found.filter { seen.insert($0.bundleIdentifier).inserted }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    static func installCommandLink() throws -> String {
        guard let executable = Bundle.main.executableURL?.path else {
            throw MacLaunchError.missingExecutable("BX")
        }
        let home = home()
        let candidates = ["/usr/local/bin/bx", joinPath(home, "bin/bx")]
        for destination in candidates {
            let parent = parentPath(destination)
            var isDir: ObjCBool = false
            if !FileManager.default.fileExists(atPath: parent, isDirectory: &isDir) {
                guard (try? FileManager.default.createDirectory(atPath: parent, withIntermediateDirectories: true)) != nil else {
                    continue
                }
            }
            guard FileManager.default.isWritableFile(atPath: parent) else { continue }
            if FileManager.default.fileExists(atPath: destination) {
                let values = try URL(fileURLWithPath: destination).resourceValues(forKeys: [.isSymbolicLinkKey])
                guard values.isSymbolicLink == true else { continue }
                try FileManager.default.removeItem(atPath: destination)
            }
            try FileManager.default.createSymbolicLink(atPath: destination, withDestinationPath: executable)
            return destination
        }
        throw MacLaunchError.missingExecutable("a writable directory for the bx command")
    }
}

private func openInTerminal(
    _ prepared: PreparedLaunch,
    executable: String,
    profilePath: String,
    script: String,
    terminalBundleIdentifier: String?
) throws {
    var lines = [
        "#!/bin/bash",
        "set -euo pipefail",
        "bx_cleanup() { /bin/rm -f -- \(shellQuote(profilePath)) \(shellQuote(script)); }",
        "trap bx_cleanup EXIT",
    ]
    if let currentDirectory = prepared.currentDirectory {
        lines.append("cd \(shellQuote(currentDirectory))")
    }
    lines.append("bx_environment=('BX_SANDBOX=1')")
    for name in prepared.environment.keys.sorted() where name != "BX_SANDBOX" && shellName(name) {
        lines.append("if [[ ${\(name)+x} ]]; then bx_environment+=(\"\(name)=${\(name)}\"); fi")
    }
    let args = prepared.arguments.map(shellQuote).joined(separator: " ")
    lines.append(
        "/usr/bin/env -i \"${bx_environment[@]}\" /usr/bin/sandbox-exec -f \(shellQuote(profilePath)) -- \(shellQuote(executable)) \(args)"
    )
    do {
        try writeTextFile(script, lines.joined(separator: "\n") + "\n")
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: script)
        let bundle = terminalBundleIdentifier ?? "com.apple.Terminal"
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        process.arguments = ["-b", bundle, script]
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw MacLaunchError.terminalLaunchFailed(bundle) }
    } catch {
        try? FileManager.default.removeItem(atPath: script)
        throw error
    }
}

private func shellName(_ name: String) -> Bool {
    let bytes = name.utf8
    func isNameStart(_ byte: UInt8) -> Bool {
        (65...90).contains(byte) || (97...122).contains(byte) || byte == 95
    }
    guard let first = bytes.first, isNameStart(first) else { return false }
    return bytes.dropFirst().allSatisfy { isNameStart($0) || (48...57).contains($0) }
}

private func shellQuote(_ value: String) -> String {
    "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

private func bundleInfo(of url: URL) -> (name: String, bundleIdentifier: String)? {
    let plist = url.appendingPathComponent("Contents/Info.plist")
    guard let data = try? Data(contentsOf: plist),
          let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          let bundleIdentifier = info["CFBundleIdentifier"] as? String
    else { return nil }
    let name = (info["CFBundleDisplayName"] as? String) ?? (info["CFBundleName"] as? String) ?? url.deletingPathExtension().lastPathComponent
    return (name, bundleIdentifier)
}

private func mainExecutable(of url: URL) -> String? {
    let plist = url.appendingPathComponent("Contents/Info.plist")
    guard let data = try? Data(contentsOf: plist),
          let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          let name = info["CFBundleExecutable"] as? String
    else { return nil }
    let path = url.appendingPathComponent("Contents/MacOS").appendingPathComponent(name).path
    return FileManager.default.isExecutableFile(atPath: path) ? path : nil
}

private func isElectron(_ url: URL) -> Bool {
    FileManager.default.fileExists(atPath: url.appendingPathComponent("Contents/Frameworks/Electron Framework.framework").path)
}

private func sandboxEntitlements(of url: URL) -> String {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
    process.arguments = ["-d", "--entitlements", "-", url.path]
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    do { try process.run() } catch { return "" }
    process.waitUntilExit()
    return String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
}
