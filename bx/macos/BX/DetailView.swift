import BXCore
import SwiftUI

struct DetailView: View {
    @ObservedObject var model: AppModel
    var launcher: Launcher
    @State private var confirmDelete = false
    @State private var projectDraft = ""
    @State private var argumentsDraft = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let policyError = model.policyError, !policyError.isEmpty {
                Text(policyError)
                    .font(.callout)
                    .foregroundStyle(.orange)
                    .textSelection(.enabled)
            }
            TabView {
                general.tabItem { Text("General") }
                access.tabItem { Text("Access") }
                files.tabItem { Text("Files") }
                environment.tabItem { Text("Environment") }
            }
        }
        .padding(16)
        .navigationTitle(launcher.name)
        .alert("Delete this launcher?", isPresented: $confirmDelete) {
            Button("Delete", role: .destructive) { model.deleteSelected() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The launcher and its rules are removed. The app and the project folder stay where they are.")
        }
    }

    private var general: some View {
        Form {
            TextField("Name", text: name)
            TextField("Alias", text: alias)
            TextField("Project folder", text: $projectDraft, prompt: Text("None"))
                .onSubmit { commitProject() }
            Text("Press Return to use this folder. Further folders are rules on the Files tab.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Toggle("Use the folder the command is typed in", isOn: invocation)
            TextField("Extra arguments", text: $argumentsDraft, axis: .vertical)
                .lineLimit(2...4)
                .onSubmit { commitArguments() }
            Text("One argument per line. A path on its own line is opened read-write.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Picker("Terminal", selection: terminal) {
                Text("Settings default").tag(nil as String?)
                Text("Terminal").tag(Optional("com.apple.Terminal"))
                Text("iTerm2").tag(Optional("com.googlecode.iterm2"))
                Text("Ghostty").tag(Optional("com.mitchellh.ghostty"))
            }
            LabeledContent("App identifier", value: launcher.subject.bundleIdentifier ?? launcher.subject.command ?? launcher.subject.displayName)
            LabeledContent("Launcher identifier", value: launcher.id)
            Button("Delete this launcher", role: .destructive) { confirmDelete = true }
        }
        .formStyle(.grouped)
        .onAppear(perform: syncDrafts)
        .onChange(of: launcher.id) { _, _ in syncDrafts() }
    }

    private var access: some View {
        Form {
            Toggle("Developer tools", isOn: flag(\.developerTools))
            Text("Toolchains, Homebrew, ~/.gitconfig, and ~/.config. GitHub and Google Cloud logins in ~/.config stay blocked.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Toggle("Open files and links in other apps", isOn: flag(\.openOtherApps))
            Text("Allows open(1). The other app is not in this sandbox.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Picker("Network", selection: network) {
                Text("Full access").tag(NetworkAccess.full)
                Text("This Mac only").tag(NetworkAccess.localhost)
                Text("No network").tag(NetworkAccess.none)
            }
            Toggle("Use the SSH agent", isOn: flag(\.sshAgent))
            Text("The session can sign with the agent. It still cannot read ~/.ssh.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Toggle("Use Docker", isOn: flag(\.docker))
            Text("The Docker daemon runs outside the sandbox and can mount the rest of the disk.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .formStyle(.grouped)
    }

    private var files: some View {
        Group {
            if let policy = model.policy {
                VStack(alignment: .leading, spacing: 8) {
                    FileBrowser(model: model, path: MacLaunch.home(), policy: policy)
                    HStack {
                        Text("read-write")
                        Text("read-only")
                        Text("blocked")
                        Text("no rule")
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
            } else {
                Text(model.policyError ?? "No policy yet.")
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var environment: some View {
        Group {
            if let policy = model.policy {
                List(policy.environment, id: \.name) { decision in
                    HStack {
                        Image(systemName: decision.passed ? "checkmark.circle" : "xmark.circle")
                            .foregroundStyle(decision.passed ? .green : .red)
                        Text(decision.name)
                        Spacer()
                        Text(decision.reason)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    .contextMenu {
                        Button("Pass — this launcher") { model.setEnvironmentRule(name: decision.name, pass: true, clear: false, global: false) }
                        Button("Hold back — this launcher") { model.setEnvironmentRule(name: decision.name, pass: false, clear: false, global: false) }
                        Button("Pass — all launchers") { model.setEnvironmentRule(name: decision.name, pass: true, clear: false, global: true) }
                        Button("Hold back — all launchers") { model.setEnvironmentRule(name: decision.name, pass: false, clear: false, global: true) }
                        Button("Default") { model.setEnvironmentRule(name: decision.name, pass: false, clear: true, global: false) }
                    }
                }
            } else {
                Text(model.policyError ?? "No policy yet.")
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var name: Binding<String> {
        Binding(
            get: { launcher.name },
            set: { value in model.update(launcher.id) { $0.name = value; $0.nameEdited = true } }
        )
    }

    private var alias: Binding<String> {
        Binding(
            get: { launcher.alias },
            set: { value in
                let taken = Set(model.state.launchers.filter { $0.id != launcher.id }.map(\.alias))
                model.update(launcher.id) { $0.alias = uniqueAlias(value, taken: taken) }
            }
        )
    }

    private func syncDrafts() {
        projectDraft = launcher.projectFolder ?? ""
        argumentsDraft = launcher.extraArguments.joined(separator: "\n")
    }

    private func commitProject() {
        let trimmed = projectDraft.trimmingCharacters(in: .whitespaces)
        model.update(launcher.id, refresh: true) {
            $0.projectFolder = trimmed.isEmpty ? nil : normalizePath(expandingTilde(trimmed, home: MacLaunch.home()))
        }
    }

    private func commitArguments() {
        let lines = argumentsDraft.split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
        model.update(launcher.id, refresh: true) { $0.extraArguments = lines }
    }

    private var invocation: Binding<Bool> {
        Binding(
            get: { launcher.useInvocationFolder },
            set: { value in model.update(launcher.id) { $0.useInvocationFolder = value } }
        )
    }

    private var terminal: Binding<String?> {
        Binding(
            get: { launcher.terminalBundleIdentifier },
            set: { value in model.update(launcher.id) { $0.terminalBundleIdentifier = value } }
        )
    }

    private var network: Binding<NetworkAccess> {
        Binding(
            get: { launcher.network },
            set: { value in model.update(launcher.id, refresh: true) { $0.network = value } }
        )
    }

    private func flag(_ keyPath: WritableKeyPath<Launcher, Bool>) -> Binding<Bool> {
        Binding(
            get: { launcher[keyPath: keyPath] },
            set: { value in model.update(launcher.id, refresh: true) { $0[keyPath: keyPath] = value } }
        )
    }
}

private struct FileBrowser: View {
    @ObservedObject var model: AppModel
    var path: String
    var policy: ResolvedPolicy

    var body: some View {
        List {
            FileRow(model: model, path: path, policy: policy, root: true)
        }
    }
}

private struct FileRow: View {
    @ObservedObject var model: AppModel
    var path: String
    var policy: ResolvedPolicy
    var root: Bool = false
    @State private var children: [String] = []
    @State private var expanded = false

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            ForEach(children, id: \.self) { child in
                FileRow(model: model, path: child, policy: policy)
            }
        } label: {
            HStack {
                Text(root ? path : lastPathComponent(path))
                Spacer()
                Text(accessLabel)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .onChange(of: expanded) { _, isOpen in
            if isOpen { children = directoryChildren(path) }
        }
        .contextMenu {
            Button("Read and write — this launcher") { model.setPathRule(path, edit: .readWrite, global: false) }
            Button("Read only — this launcher") { model.setPathRule(path, edit: .readOnly, global: false) }
            Button("No access — this launcher") { model.setPathRule(path, edit: .blocked, global: false) }
            Button("Default — this launcher") { model.setPathRule(path, edit: .clear, global: false) }
            Divider()
            Button("Read and write — all launchers") { model.setPathRule(path, edit: .readWrite, global: true) }
            Button("Read only — all launchers") { model.setPathRule(path, edit: .readOnly, global: true) }
            Button("No access — all launchers") { model.setPathRule(path, edit: .blocked, global: true) }
            Button("Default — all launchers") { model.setPathRule(path, edit: .clear, global: true) }
        }
    }

    private var accessLabel: String {
        switch accessOf(path, policy: policy) {
        case .readWrite: return "read-write"
        case .readOnly: return "read-only"
        case .blocked: return "blocked"
        case .readable: return "readable"
        case .unspecified, nil: return "no rule"
        }
    }
}

private func directoryChildren(_ path: String) -> [String] {
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: path, isDirectory: &isDir), isDir.boolValue else { return [] }
    let names = (try? FileManager.default.contentsOfDirectory(atPath: path)) ?? []
    return names.sorted { $0.localizedStandardCompare($1) == .orderedAscending }.map { joinPath(path, $0) }
}
