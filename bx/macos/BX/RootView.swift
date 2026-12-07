import BXCore
import SwiftUI

struct RootView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        NavigationSplitView {
            List(selection: $model.selection) {
                Section("Launchers") {
                    ForEach(model.state.launchers) { launcher in
                        VStack(alignment: .leading) {
                            Text(launcher.name)
                            Text(launcher.alias).font(.caption).foregroundStyle(.secondary)
                        }
                        .tag(Optional(launcher.id))
                    }
                }
                Section("Running") {
                    if model.state.sessions.isEmpty {
                        Text("None").foregroundStyle(.secondary)
                    }
                    ForEach(model.state.sessions) { session in
                        HStack {
                            Text(model.launcherName(session.launcherID))
                            Spacer()
                            Button("End") { model.end(session) }
                        }
                    }
                }
            }
            .navigationSplitViewColumnWidth(min: 200, ideal: 240)
        } detail: {
            if let launcher = model.selectedLauncher() {
                DetailView(model: model, launcher: launcher)
            } else {
                VStack(spacing: 12) {
                    Text("No launchers yet")
                    Text("A launcher starts an app so it can only work in the folders you choose.")
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                    Button("New Launcher…") { model.beginAssistant(folder: nil) }
                }
                .frame(maxWidth: 360)
            }
        }
        .toolbar {
            Button("New Launcher…") { model.beginAssistant(folder: nil) }
            Button("Launch") { model.launchSelected() }
                .keyboardShortcut(.defaultAction)
                .disabled(model.selectedLauncher() == nil)
        }
        .sheet(item: $model.assistant) { draft in
            AssistantView(model: model, draft: draft)
        }
        .alert("This app is already running", isPresented: $model.confirmRunning) {
            Button("Launch anyway") {
                if let pending = model.pending { model.launch(pending, confirmed: true) }
            }
            Button("Cancel", role: .cancel) { model.pending = nil }
        } message: {
            Text("A copy that is already open is not in this sandbox. Quit it first, or the new window joins that copy.")
        }
        .alert("BX", isPresented: Binding(
            get: { model.message != nil },
            set: { if !$0 { model.message = nil } }
        )) {
            Button("OK", role: .cancel) { model.message = nil }
        } message: {
            Text(model.message ?? "")
        }
        .onChange(of: model.selection) { _, _ in model.refreshPolicy() }
        .onAppear { model.reload() }
        .frame(minWidth: 760, minHeight: 480)
    }
}

struct SettingsView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        Form {
            Picker("Terminal for commands", selection: terminal) {
                Text("Terminal").tag("com.apple.Terminal")
                Text("iTerm2").tag("com.googlecode.iterm2")
                Text("Ghostty").tag("com.mitchellh.ghostty")
            }
            Text("The terminal window stays outside the sandbox. The command inside it does not.")
                .font(.callout)
                .foregroundStyle(.secondary)
            Button("Install bx command") { model.installCommand() }
            if !model.commandNote.isEmpty {
                Text(model.commandNote).font(.callout)
            }
        }
        .padding(20)
        .frame(width: 480)
    }

    private var terminal: Binding<String> {
        Binding(
            get: { model.state.terminalBundleIdentifier ?? "com.apple.Terminal" },
            set: { value in
                model.state.terminalBundleIdentifier = value
                model.save()
            }
        )
    }
}
