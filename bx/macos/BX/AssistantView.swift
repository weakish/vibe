import AppKit
import BXCore
import SwiftUI
import UniformTypeIdentifiers

struct AssistantView: View {
    @ObservedObject var model: AppModel
    @State var draft: AssistantDraft
    @State private var knownApps: [KnownTool] = []
    @State private var knownCommands: [KnownTool] = []
    @State private var otherApps: [InstalledApp] = []
    @State private var customCommand = ""
    @State private var pickingApp = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(title).font(.title2)
            switch draft.step {
            case 0:
                chooseSubject
            case 1:
                chooseFolders
            default:
                chooseName
            }
            HStack {
                Button("Cancel") { model.assistant = nil }
                Spacer()
                if draft.step > 0 {
                    Button("Back") { draft.step -= 1 }
                }
                Button(draft.step == 2 ? "Create" : "Continue") { advance() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(draft.step == 0 && draft.subject == nil && customCommand.isEmpty)
            }
        }
        .padding(20)
        .frame(minWidth: 520, minHeight: 420)
        .onAppear(perform: loadChoices)
        .fileImporter(isPresented: $pickingApp, allowedContentTypes: [.application]) { result in
            guard case .success(let url) = result else { return }
            adopt(url)
        }
    }

    private var title: String {
        switch draft.step {
        case 0: return "Choose an app or a command"
        case 1: return "Choose work folders"
        default: return "Name the launcher"
        }
    }

    private var chooseSubject: some View {
        List {
            Section("Apps") {
                ForEach(knownApps) { tool in
                    subjectRow(.application(bundleIdentifier: tool.bundleIdentifier ?? "", displayName: tool.name), title: tool.name)
                }
            }
            Section("Command line") {
                ForEach(knownCommands) { tool in
                    subjectRow(.command(executable: tool.command ?? tool.id, displayName: tool.name), title: tool.name)
                }
                TextField("Other command", text: $customCommand)
                    .onSubmit { useCustomCommand() }
            }
            Section("Other apps on this Mac") {
                ForEach(otherApps) { app in
                    subjectRow(
                        .application(bundleIdentifier: app.bundleIdentifier, displayName: app.name),
                        title: app.name
                    )
                }
                Button("Choose app…") { pickingApp = true }
            }
        }
    }

    private var chooseFolders: some View {
        VStack(alignment: .leading) {
            Text("Ticked folders are readable and writable. The session starts in the first one. Continue with nothing ticked and the app still runs confined.")
                .font(.callout)
                .foregroundStyle(.secondary)
            List {
                ForEach(homeDirectories, id: \.self) { path in
                    Toggle(isOn: folderBinding(path)) {
                        Text(lastPathComponent(path))
                    }
                }
            }
        }
    }

    private var chooseName: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("Name", text: nameBinding)
            if let subject = draft.subject {
                Text(subject.displayName).foregroundStyle(.secondary)
            }
            if draft.folders.isEmpty {
                Text("No project folder. The app can use its own settings and, when developer tools are on, the toolchains it needs.")
                    .font(.callout)
            } else {
                Text("Project folder: \(draft.folders[0])")
                if draft.folders.count > 1 {
                    Text("Also open: \(draft.folders.dropFirst().joined(separator: ", "))")
                        .font(.callout)
                }
            }
        }
    }

    private func subjectRow(_ subject: LaunchSubject, title: String) -> some View {
        Button {
            draft.subject = subject
            customCommand = ""
            fillName()
        } label: {
            HStack {
                Text(title)
                Spacer()
                if draft.subject == subject { Image(systemName: "checkmark") }
            }
        }
        .buttonStyle(.plain)
    }

    private var homeDirectories: [String] {
        let home = MacLaunch.home()
        let names = (try? FileManager.default.contentsOfDirectory(atPath: home)) ?? []
        return names.sorted().compactMap { name in
            guard !name.hasPrefix(".") else { return nil }
            let path = joinPath(home, name)
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: path, isDirectory: &isDir), isDir.boolValue else { return nil }
            return path
        }
    }

    private func folderBinding(_ path: String) -> Binding<Bool> {
        Binding(
            get: { draft.folders.contains(path) },
            set: { on in
                draft.folders.removeAll { $0 == path }
                if on { draft.folders.append(path) }
                fillName()
            }
        )
    }

    private var nameBinding: Binding<String> {
        Binding(
            get: { draft.name },
            set: { value in
                draft.name = value
                draft.nameEdited = true
            }
        )
    }

    private func loadChoices() {
        let installed = Set(MacLaunch.installedApplications().map(\.bundleIdentifier))
        knownApps = Catalog.tools.filter { tool in
            guard let bundle = tool.bundleIdentifier else { return false }
            return installed.contains(bundle) || NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) != nil
        }
        knownCommands = Catalog.tools.filter { tool in
            guard let command = tool.command else { return false }
            return MacLaunch.which(command) != nil
        }
        let knownBundles = Set(Catalog.tools.compactMap(\.bundleIdentifier))
        otherApps = MacLaunch.installedApplications().filter { !knownBundles.contains($0.bundleIdentifier) }
    }

    private func useCustomCommand() {
        let command = customCommand.trimmingCharacters(in: .whitespaces)
        guard !command.isEmpty else { return }
        draft.subject = .command(executable: command, displayName: command)
        fillName()
    }

    private func adopt(_ url: URL) {
        let plist = url.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: plist),
              let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              let bundle = info["CFBundleIdentifier"] as? String
        else {
            model.message = "That file is not an application bundle."
            return
        }
        let name = (info["CFBundleName"] as? String) ?? url.deletingPathExtension().lastPathComponent
        draft.subject = .application(bundleIdentifier: bundle, displayName: name)
        fillName()
    }

    private func fillName() {
        guard !draft.nameEdited, let subject = draft.subject else { return }
        draft.name = suggestedLauncherName(tool: subject.displayName, projectFolder: draft.folders.first)
    }

    private func advance() {
        if draft.step == 0 {
            if draft.subject == nil { useCustomCommand() }
            guard draft.subject != nil else { return }
            fillName()
        }
        if draft.step == 2 {
            model.finishAssistant(draft)
            return
        }
        draft.step += 1
    }
}
