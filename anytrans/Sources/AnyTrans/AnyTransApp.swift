import AnyTransCore
import AppKit
import SwiftUI
import UniformTypeIdentifiers

@main
struct AnyTransApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .frame(minWidth: 980, minHeight: 640)
        }
        .commands {
            CommandGroup(replacing: .newItem) {}
        }
    }
}

enum Pane: String, CaseIterable, Hashable, Identifiable {
    case devices
    case transfer
    case backups
    case schedule
    case tools

    var id: Self { self }

    var title: String {
        switch self {
        case .devices: "Devices"
        case .transfer: "Transfer"
        case .backups: "Backups"
        case .schedule: "Schedule"
        case .tools: "Tools"
        }
    }
}

struct RootView: View {
    @ObservedObject var model: AppModel
    @State private var pane: Pane? = .devices

    var body: some View {
        NavigationSplitView {
            List(Pane.allCases, selection: $pane) { pane in
                Text(pane.title)
            }
            .navigationSplitViewColumnWidth(min: 160, ideal: 180)
            .safeAreaInset(edge: .bottom) {
                Text("Independent Mac app. Not iMobie or Setapp.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(12)
            }
        } detail: {
            Group {
                switch pane ?? .devices {
                case .devices:
                    DevicePane(model: model)
                case .transfer:
                    TransferPane(model: model)
                case .backups:
                    BackupPane(model: model)
                case .schedule:
                    SchedulePane(model: model)
                case .tools:
                    ToolsPane(model: model)
                }
            }
            .padding(16)
        }
        .onAppear { model.startScheduleTimer() }
        .toolbar {
            if model.busy {
                ProgressView().controlSize(.small)
            }
        }
        .safeAreaInset(edge: .bottom) { statusBar }
    }

    private var statusBar: some View {
        HStack {
            Text(model.status)
            Spacer()
            if let error = model.errorMessage {
                Text(error).foregroundStyle(.red).lineLimit(2)
            }
        }
        .font(.callout)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(.bar)
    }
}

func chooseFolder(create: Bool) -> URL? {
    let panel = NSOpenPanel()
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.canCreateDirectories = create
    panel.allowsMultipleSelection = false
    return panel.runModal() == .OK ? panel.url : nil
}

func chooseFile(extensions: [String]? = nil) -> URL? {
    let panel = NSOpenPanel()
    panel.canChooseFiles = true
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = false
    if let extensions {
        panel.allowedContentTypes = extensions.compactMap { UTType(filenameExtension: $0) }
    }
    return panel.runModal() == .OK ? panel.url : nil
}

func confirmDelete(_ message: String) -> Bool {
    let alert = NSAlert()
    alert.messageText = message
    alert.alertStyle = .warning
    alert.addButton(withTitle: "Delete")
    alert.addButton(withTitle: "Cancel")
    return alert.runModal() == .alertFirstButtonReturn
}
