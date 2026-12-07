import AnyTransCore
import SwiftUI

struct DevicePane: View {
    @ObservedObject var model: AppModel
    @State private var category = "all"
    @State private var query = ""

    var body: some View {
        HSplitView {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Button("Add Folder") { if let url = chooseFolder(create: true) { model.add(url: url) } }
                    Button("Scan Devices") { model.discover() }
                    Button("Remove") { model.removeSelectedLibrary() }
                        .disabled(model.selectedLibrary == nil)
                }
                List(selection: $model.selectedLibraryID) {
                    ForEach(model.state.libraries) { library in
                        VStack(alignment: .leading) {
                            Text(library.name)
                            Text(library.kind == .itunesBackup ? "Finder backup" : "Library")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .tag(library.id)
                    }
                }
            }
            .frame(minWidth: 220, idealWidth: 260)
            detail
                .frame(minWidth: 420)
        }
        .disabled(model.busy)
        .onChange(of: model.selectedLibraryID) { _, _ in model.refresh() }
    }

    @ViewBuilder
    private var detail: some View {
        if let library = model.selectedLibrary {
            VStack(alignment: .leading, spacing: 8) {
                Text(library.name).font(.title2)
                Text(library.path).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                if library.kind == .itunesBackup {
                    backupDetail(library)
                } else {
                    contentDetail(library)
                }
            }
        } else {
            ContentUnavailableView(
                "No device",
                systemImage: "iphone",
                description: Text("Add a folder of photos, music, and other files, or a Finder backup.")
            )
        }
    }

    private func contentDetail(_ library: LibraryRecord) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            controls
            Table(filteredContent, selection: $model.selection) {
                TableColumn("Name", value: \.name)
                TableColumn("Category") { Text($0.category.title) }
                TableColumn("Size") { Text(formatByteCount($0.byteCount)) }
            }
            HStack {
                Button("Back Up") { model.backupSelectedLibrary() }
                Button("Export") {
                    if let url = chooseFolder(create: true) {
                        model.exportContent(to: url, clash: .rename)
                    }
                }
                Button("Delete") {
                    if confirmDelete("Delete the selected files from this library?") {
                        model.deleteSelectedFiles()
                    }
                }
                .disabled(model.selection.isEmpty)
            }
        }
    }

    private func backupDetail(_ library: LibraryRecord) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if model.backupEncrypted {
                ContentUnavailableView(
                    "Encrypted backup",
                    systemImage: "lock",
                    description: Text("AnyTrans leaves encrypted Finder backups alone.")
                )
            } else {
                controls
                Table(filteredBackup, selection: $model.selection) {
                    TableColumn("Name", value: \.name)
                    TableColumn("Category") { Text($0.category.title) }
                    TableColumn("Size") { Text(formatByteCount($0.byteCount)) }
                }
                if let apps = model.backupCatalog?.apps, !apps.isEmpty {
                    Text(apps.map(\.displayName).joined(separator: ", "))
                        .font(.caption)
                        .lineLimit(2)
                }
                Button("Extract") {
                    if let url = chooseFolder(create: true) {
                        model.extractBackup(categories: selectedCategories, to: url)
                    }
                }
            }
        }
    }

    private var controls: some View {
        HStack {
            Picker("Category", selection: $category) {
                Text("All").tag("all")
                ForEach(MediaCategory.allCases) { item in
                    Text(item.title).tag(item.rawValue)
                }
            }
            .frame(maxWidth: 220)
            TextField("Filter", text: $query)
        }
    }

    private var selectedCategories: Set<MediaCategory> {
        if category == "all" { return Set(MediaCategory.allCases) }
        return [MediaCategory(rawValue: category)].compactMap { $0 }.reduce(into: Set()) { $0.insert($1) }
    }

    private var filteredContent: [MediaItem] {
        model.contentItems.filter(matches)
    }

    private var filteredBackup: [BackupEntry] {
        (model.backupCatalog?.entries ?? []).filter(matches)
    }

    private func matches(_ name: String, _ itemCategory: MediaCategory) -> Bool {
        let categoryMatches = category == "all" || itemCategory.rawValue == category
        let queryMatches = query.isEmpty || name.localizedCaseInsensitiveContains(query)
        return categoryMatches && queryMatches
    }

    private func matches(_ item: MediaItem) -> Bool {
        matches(item.name, item.category)
    }

    private func matches(_ item: BackupEntry) -> Bool {
        matches(item.name, item.category)
    }
}
