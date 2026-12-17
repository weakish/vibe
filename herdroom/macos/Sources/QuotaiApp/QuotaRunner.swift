import Darwin
import Foundation
import QuotaiCore
import SQLite3

// quota.py waits up to 180s for the grok TUI, then the usage modal, then agy
// and codex. Eight minutes covers a slow success. After SIGTERM, herdr or
// tmux cleanup needs longer than a couple of seconds, so the kill grace is 20s.
let quotaProcessTimeout: TimeInterval = 480
let quotaTerminateGrace: TimeInterval = 20
private let loginShellTimeout: TimeInterval = 5

struct QuotaProcessOutput: Sendable {
    var stdout: String
    var stderr: String
    var exitCode: Int32?
    var failure: QuotaRunFailure?
    var installedAgents: Set<String>? = nil
}

final class QuotaRunner: @unchecked Sendable {
    private let lock = NSLock()
    private var current: Process?
    private var cachedPath: String?
    private var stopped = false

    func stop() {
        lock.lock()
        defer { lock.unlock() }
        stopped = true
        if let current, current.isRunning {
            current.terminate()
        }
    }

    func fetch() -> QuotaProcessOutput {
        let environment = ProcessInfo.processInfo.environment
        let executable = executablePath()
        let workingDirectory = FileManager.default.currentDirectoryPath
        switch resolveQuotaScript(
            environment: environment,
            executablePath: executable,
            workingDirectory: workingDirectory,
            isFile: isExistingFile
        ) {
        case let .found(script):
            return runScript(script, environment: environment, workingDirectory: workingDirectory)
        case let .overrideMissing(path):
            return QuotaProcessOutput(
                stdout: "",
                stderr: "",
                exitCode: nil,
                failure: .scriptOverrideMissing(path)
            )
        case .notFound:
            return QuotaProcessOutput(stdout: "", stderr: "", exitCode: nil, failure: .scriptNotFound)
        }
    }

    private func runScript(
        _ script: String,
        environment: [String: String],
        workingDirectory: String
    ) -> QuotaProcessOutput {
        let path = resolvedCommandPath(environment: environment, workingDirectory: workingDirectory)
        switch resolvePython(
            environment: environment,
            path: path,
            workingDirectory: workingDirectory,
            isExecutable: isExecutableFile
        ) {
        case let .found(python):
            return runQuota(python: python, script: script, environment: environment, path: path)
        case let .overrideMissing(python):
            return QuotaProcessOutput(
                stdout: "",
                stderr: "",
                exitCode: nil,
                failure: .pythonOverrideMissing(python)
            )
        case .notFound:
            return QuotaProcessOutput(stdout: "", stderr: "", exitCode: nil, failure: .pythonNotFound)
        }
    }

    private func runQuota(
        python: String,
        script: String,
        environment: [String: String],
        path: String
    ) -> QuotaProcessOutput {
        let keychainKey = OpenCodeGoKeychain.read()
        var childEnvironment = environmentWithOpenCodeGoKey(environment, keychainKey: keychainKey)
        childEnvironment["PATH"] = path
        var installedAgents = Set(QuotaPoolID.agents.filter {
            $0 != "opencode-go" && findExecutable(named: $0, path: path, isExecutable: isExecutableFile) != nil
        })
        let home = environment["HOME"] ?? NSHomeDirectory()
        if hasOpenCodeGoKey(
            environment: environment,
            hasKeychainKey: keychainKey != nil,
            home: home,
            fileText: { try? String(contentsOfFile: $0, encoding: .utf8) },
            hasOpenCodeDatabaseCredential: openCodeDatabaseHasCredential(at:)
        ) {
            installedAgents.insert("opencode-go")
        }
        // Pipes are not a terminal, so quota.py writes the JSON summary.
        let finished = runProcess(
            executable: python,
            arguments: [script],
            environment: childEnvironment,
            workingDirectory: parentDirectory(script),
            timeout: quotaProcessTimeout,
            grace: quotaTerminateGrace
        )
        if let startError = finished.startError {
            return QuotaProcessOutput(
                stdout: "",
                stderr: "",
                exitCode: nil,
                failure: .couldNotStart("could not run \(python): \(startError)"),
                installedAgents: installedAgents
            )
        }
        let stdout = decodeProcessText(finished.stdout, name: "stdout")
        let stderr = decodeProcessText(finished.stderr, name: "stderr")
        if let note = stdout.note {
            return QuotaProcessOutput(
                stdout: "",
                stderr: stderr.text,
                exitCode: finished.exitCode,
                failure: .unreadableOutput(note),
                installedAgents: installedAgents
            )
        }
        var stderrText = stderr.text
        if let note = stderr.note {
            if !stderrText.isEmpty && !stderrText.hasSuffix("\n") {
                stderrText += "\n"
            }
            stderrText += note + "\n"
        }
        if finished.timedOut {
            return QuotaProcessOutput(
                stdout: stdout.text,
                stderr: stderrText,
                exitCode: finished.exitCode,
                failure: .timedOut,
                installedAgents: installedAgents
            )
        }
        return QuotaProcessOutput(
            stdout: stdout.text,
            stderr: stderrText,
            exitCode: finished.exitCode,
            failure: nil,
            installedAgents: installedAgents
        )
    }

    // GUI apps do not see the shell PATH. Read it once from a login zsh.
    private func resolvedCommandPath(environment: [String: String], workingDirectory: String) -> String {
        lock.lock()
        if let cachedPath {
            lock.unlock()
            return cachedPath
        }
        lock.unlock()
        let home = environment["HOME"] ?? ""
        let current = environment["PATH"] ?? ""
        let base = loginShellPath() ?? current
        let resolved = augmentedPath(home: home, current: base, workingDirectory: workingDirectory)
        lock.lock()
        if cachedPath == nil {
            cachedPath = resolved
        }
        let path = cachedPath ?? resolved
        lock.unlock()
        return path
    }

    private func loginShellPath() -> String? {
        let zsh = "/bin/zsh"
        guard isExecutableFile(zsh) else {
            return nil
        }
        let finished = runProcess(
            executable: zsh,
            arguments: ["-lc", "printf '%s' \"QUOTAI_PATH:$PATH\""],
            environment: nil,
            workingDirectory: nil,
            timeout: loginShellTimeout,
            grace: 1
        )
        guard finished.exitCode == 0, !finished.timedOut else {
            return nil
        }
        guard let text = String(data: finished.stdout, encoding: .utf8) else {
            return nil
        }
        return pathFromLoginShellOutput(text)
    }

    private func runProcess(
        executable: String,
        arguments: [String],
        environment: [String: String]?,
        workingDirectory: String?,
        timeout: TimeInterval,
        grace: TimeInterval
    ) -> FinishedProcess {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        if let environment {
            process.environment = environment
        }
        if let workingDirectory, !workingDirectory.isEmpty {
            process.currentDirectoryURL = URL(fileURLWithPath: workingDirectory, isDirectory: true)
        }
        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe
        process.standardInput = FileHandle.nullDevice
        let exited = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in
            exited.signal()
        }
        let stdout: CollectedOutput
        let stderr: CollectedOutput
        do {
            stdout = try CollectedOutput(pipe: stdoutPipe)
            stderr = try CollectedOutput(pipe: stderrPipe)
            try start(process)
        } catch {
            return FinishedProcess(
                stdout: Data(),
                stderr: Data(),
                exitCode: nil,
                timedOut: false,
                startError: error.localizedDescription
            )
        }
        defer {
            lock.lock()
            if current === process {
                current = nil
            }
            lock.unlock()
        }
        // Drain without waiting for EOF. A child can inherit the pipe and
        // keep read-to-end blocked after quota.py has exited.
        let timedOut = waitForProcess(
            process,
            exited: exited,
            timeout: timeout,
            grace: grace,
            drain: {
                stdout.drain()
                stderr.drain()
            }
        )
        stdout.drain()
        stderr.drain()
        let exitCode: Int32? = process.isRunning ? nil : process.terminationStatus
        return FinishedProcess(
            stdout: stdout.data,
            stderr: stderr.data,
            exitCode: exitCode,
            timedOut: timedOut,
            startError: nil
        )
    }

    private func start(_ process: Process) throws {
        lock.lock()
        defer { lock.unlock() }
        guard !stopped else { throw CancellationError() }
        try process.run()
        current = process
    }
}

private struct FinishedProcess {
    var stdout: Data
    var stderr: Data
    var exitCode: Int32?
    var timedOut: Bool
    var startError: String?
}

private final class CollectedOutput {
    private var storage = Data()
    private let handle: FileHandle
    private let fd: Int32

    init(pipe: Pipe) throws {
        handle = pipe.fileHandleForReading
        fd = handle.fileDescriptor
        let flags = fcntl(fd, F_GETFL)
        guard flags >= 0, fcntl(fd, F_SETFL, flags | O_NONBLOCK) >= 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
    }

    func drain() {
        var chunk = [UInt8](repeating: 0, count: 8192)
        // Give the other pipe and the timeout a turn even during constant output.
        for _ in 0..<32 {
            let count = chunk.withUnsafeMutableBytes { raw -> ssize_t in
                guard let base = raw.baseAddress else { return 0 }
                return Darwin.read(fd, base, raw.count)
            }
            if count > 0 {
                storage.append(contentsOf: chunk.prefix(Int(count)))
                continue
            }
            if count < 0 && errno == EINTR {
                continue
            }
            return
        }
    }

    var data: Data { storage }
}

private func waitForProcess(
    _ process: Process,
    exited: DispatchSemaphore,
    timeout: TimeInterval,
    grace: TimeInterval,
    drain: () -> Void
) -> Bool {
    if drainUntilExit(exited, deadline: .now() + timeout, drain: drain) {
        return false
    }
    if process.isRunning {
        process.terminate()
    }
    if drainUntilExit(exited, deadline: .now() + grace, drain: drain) {
        return true
    }
    if process.isRunning {
        kill(process.processIdentifier, SIGKILL)
        _ = exited.wait(timeout: .now() + grace)
    }
    return true
}

private func drainUntilExit(_ exited: DispatchSemaphore, deadline: DispatchTime, drain: () -> Void) -> Bool {
    repeat {
        drain()
        if exited.wait(timeout: min(deadline, .now() + 0.1)) == .success {
            return true
        }
    } while DispatchTime.now() < deadline
    return false
}

private func decodeProcessText(_ data: Data, name: String) -> (text: String, note: String?) {
    if let text = String(data: data, encoding: .utf8) {
        return (text, nil)
    }
    return ("", "quota.py \(name) is not UTF-8")
}

private func executablePath() -> String {
    if let path = Bundle.main.executablePath, !path.isEmpty {
        return path
    }
    let argument = CommandLine.arguments.first ?? ""
    if argument.hasPrefix("/") {
        return argument
    }
    return joinPath(FileManager.default.currentDirectoryPath, argument)
}

private func isExistingFile(_ path: String) -> Bool {
    var isDirectory: ObjCBool = false
    return FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory) && !isDirectory.boolValue
}

private func isExecutableFile(_ path: String) -> Bool {
    isExistingFile(path) && FileManager.default.isExecutableFile(atPath: path)
}

private func openCodeDatabaseHasCredential(at path: String) -> Bool {
    guard isExistingFile(path) else {
        return false
    }
    var database: OpaquePointer?
    guard sqlite3_open_v2(path, &database, SQLITE_OPEN_READONLY, nil) == SQLITE_OK,
          let database else {
        if let database {
            sqlite3_close(database)
        }
        return false
    }
    defer { sqlite3_close(database) }
    sqlite3_busy_timeout(database, 1000)
    let sql = """
        SELECT value FROM credential
        WHERE integration_id IN ('opencode-go', 'opencode') AND active = 1
        """
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK,
          let statement else {
        return false
    }
    defer { sqlite3_finalize(statement) }
    while sqlite3_step(statement) == SQLITE_ROW {
        guard let raw = sqlite3_column_text(statement, 0) else {
            continue
        }
        if jsonCredentialHasToken(String(cString: raw)) {
            return true
        }
    }
    return false
}
