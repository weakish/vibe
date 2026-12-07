import BXCore
import Foundation
import SwiftUI

struct AssistantDraft: Identifiable {
    var id = UUID()
    var step = 0
    var subject: LaunchSubject?
    var folders: [String] = []
    var name = ""
    var nameEdited = false
}

@MainActor
final class AppModel: ObservableObject {
    @Published var state = AppState.empty()
    @Published var selection: String?
    @Published var message: String?
    @Published var assistant: AssistantDraft?
    @Published var policy: ResolvedPolicy?
    @Published var policyError: String?
    @Published var confirmRunning = false
    @Published var pending: Launcher?
    @Published var commandNote = ""

    private var home: String { MacLaunch.home() }

    init() {
        reload()
    }

    func reload() {
        do {
            state = try StateStore.load(from: BXPaths.stateFile(home: home))
        } catch {
            message = error.localizedDescription
            state = .empty()
        }
        state.sessions.removeAll { !MacLaunch.alive($0.pid) }
        if selection == nil { selection = state.launchers.first?.id }
        refreshPolicy()
    }

    func save() {
        do {
            try StateStore.save(state, to: BXPaths.stateFile(home: home))
        } catch {
            message = error.localizedDescription
        }
    }

    func selectedLauncher() -> Launcher? {
        state.launchers.first { $0.id == selection }
    }

    func update(_ id: String, refresh: Bool = false, _ body: (inout Launcher) -> Void) {
        guard let index = state.launchers.firstIndex(where: { $0.id == id }) else { return }
        body(&state.launchers[index])
        save()
        if refresh { refreshPolicy() }
    }

    func refreshPolicy() {
        guard let launcher = selectedLauncher() else {
            policy = nil
            policyError = nil
            return
        }
        do {
            let executable = try MacLaunch.resolve(launcher.subject)
            let prepared = try MacLaunch.prepare(
                launcher: launcher,
                home: home,
                invocationDirectory: nil,
                executable: executable.path,
                electron: executable.electron
            )
            policy = prepared.policy
            policyError = prepared.policy.warnings.isEmpty ? nil : prepared.policy.warnings.joined(separator: "\n")
        } catch {
            policy = nil
            policyError = error.localizedDescription
        }
    }

    func beginAssistant(folder: String?) {
        var draft = AssistantDraft()
        if let folder { draft.folders = [normalizePath(folder)] }
        assistant = draft
    }

    func finishAssistant(_ draft: AssistantDraft) {
        guard let subject = draft.subject else { return }
        let folders = draft.folders.map { normalizePath(expandingTilde($0, home: home)) }
        var launcher = makeLauncher(
            subject: subject,
            projectFolder: folders.first,
            extraFolders: Array(folders.dropFirst()),
            takenAliases: Set(state.launchers.map(\.alias))
        )
        if draft.nameEdited && !draft.name.isEmpty {
            launcher.name = draft.name
            launcher.nameEdited = true
        }
        state.launchers.append(launcher)
        selection = launcher.id
        save()
        let rule = BXPaths.launcherRule(home: home, id: launcher.id)
        if !FileManager.default.fileExists(atPath: rule) {
            let marker = subject.knownTool?.id ?? "custom"
            try? writeTextFile(rule, "# bx:defaults \(marker)\n")
        }
        assistant = nil
        refreshPolicy()
    }

    func deleteSelected() {
        guard let id = selection, let launcher = selectedLauncher() else { return }
        state.launchers.removeAll { $0.id == id }
        state.sessions.removeAll { $0.launcherID == id }
        selection = state.launchers.first?.id
        save()
        let ruleDirectory = parentPath(BXPaths.launcherRule(home: home, id: launcher.id))
        try? FileManager.default.removeItem(atPath: ruleDirectory)
        refreshPolicy()
    }

    func launchSelected() {
        guard let launcher = selectedLauncher() else { return }
        launch(launcher, confirmed: false)
    }

    func launch(_ launcher: Launcher, confirmed: Bool) {
        if let bundle = launcher.subject.bundleIdentifier, MacLaunch.isRunning(bundleIdentifier: bundle), !confirmed {
            pending = launcher
            confirmRunning = true
            return
        }
        do {
            let executable = try MacLaunch.resolve(launcher.subject)
            let prepared = try MacLaunch.prepare(
                launcher: launcher,
                home: home,
                invocationDirectory: nil,
                executable: executable.path,
                electron: executable.electron
            )
            message = prepared.policy.warnings.isEmpty ? nil : prepared.policy.warnings.joined(separator: "\n")
            if let pid = try MacLaunch.start(
                prepared,
                launcher: launcher,
                home: home,
                executable: executable.path,
                terminalBundleIdentifier: launcher.terminalBundleIdentifier ?? state.terminalBundleIdentifier
            ) {
                state.sessions.append(RunningSession(pid: pid, launcherID: launcher.id, startedAt: Date()))
                save()
            }
            policy = prepared.policy
            pending = nil
        } catch {
            message = error.localizedDescription
        }
    }

    func end(_ session: RunningSession) {
        MacLaunch.end(session.pid)
        state.sessions.removeAll { $0.pid == session.pid }
        save()
    }

    func setPathRule(_ path: String, edit: RuleEdit, global: Bool) {
        guard let launcher = selectedLauncher() else { return }
        let file = global ? BXPaths.globalRule(home: home) : BXPaths.launcherRule(home: home, id: launcher.id)
        let updated = upsertPathRule(text: readTextFile(file), path: path, home: home, edit: edit)
        do {
            try writeTextFile(file, updated)
            refreshPolicy()
        } catch {
            message = error.localizedDescription
        }
    }

    func setEnvironmentRule(name: String, pass: Bool, clear: Bool, global: Bool) {
        guard let launcher = selectedLauncher() else { return }
        let file = global ? BXPaths.globalRule(home: home) : BXPaths.launcherRule(home: home, id: launcher.id)
        let updated = upsertEnvironmentRule(text: readTextFile(file), name: name, pass: pass, clear: clear)
        do {
            try writeTextFile(file, updated)
            refreshPolicy()
        } catch {
            message = error.localizedDescription
        }
    }

    func installCommand() {
        do {
            let path = try MacLaunch.installCommandLink()
            commandNote = "Linked \(path). Open a new terminal if this directory is not on PATH yet."
        } catch {
            commandNote = error.localizedDescription
        }
    }

    func launcherName(_ id: String) -> String {
        state.launchers.first { $0.id == id }?.name ?? id
    }
}
