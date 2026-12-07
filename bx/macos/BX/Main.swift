import AppKit
import BXCore
import Darwin
import SwiftUI

@main
struct BXApp: App {
    @StateObject private var model: AppModel

    init() {
        let request = parseCLI(CommandLine.arguments)
        if case .openApp = request {
            _model = StateObject(wrappedValue: AppModel())
            return
        }
        Darwin.exit(CLI.run(request))
    }

    var body: some Scene {
        WindowGroup {
            RootView(model: model)
        }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Launcher…") { model.beginAssistant(folder: nil) }
                    .keyboardShortcut("n")
            }
        }
        MenuBarExtra("BX", systemImage: "lock.shield") {
            if model.state.launchers.isEmpty {
                Button("New Launcher…") { model.beginAssistant(folder: nil) }
            } else {
                ForEach(model.state.launchers) { launcher in
                    Button(launcher.name) { model.launch(launcher, confirmed: false) }
                }
            }
            Divider()
            Button("Quit BX") { NSApp.terminate(nil) }
        }
        Settings {
            SettingsView(model: model)
        }
    }
}
