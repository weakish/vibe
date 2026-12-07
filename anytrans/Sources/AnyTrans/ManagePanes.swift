import AnyTransCore
import SwiftUI

struct TransferPane: View {
    @ObservedObject var model: AppModel
    @State private var sourceID: UUID?
    @State private var destinationID: UUID?
    @State private var clash: ClashPolicy = .rename
    @State private var categories = Set(MediaCategory.allCases)

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Copy a library into another folder").font(.title2)
            Text("The destination is a folder you can sync to a device with Finder.")
                .foregroundStyle(.secondary)
            Picker("From", selection: $sourceID) {
                Text("Choose").tag(Optional<UUID>.none)
                ForEach(contentLibraries) { library in
                    Text(library.name).tag(Optional(library.id))
                }
            }
            Picker("To", selection: $destinationID) {
                Text("Choose").tag(Optional<UUID>.none)
                ForEach(contentLibraries) { library in
                    Text(library.name).tag(Optional(library.id))
                }
            }
            Picker("If a name exists", selection: $clash) {
                Text("Rename").tag(ClashPolicy.rename)
                Text("Skip").tag(ClashPolicy.skip)
                Text("Replace").tag(ClashPolicy.replace)
            }
            categoryToggles
            Button("Transfer") { transfer() }
                .disabled(sourceID == nil || destinationID == nil || sourceID == destinationID)
            Spacer()
        }
    }

    private var contentLibraries: [LibraryRecord] {
        model.state.libraries.filter { $0.kind == .content }
    }

    private var categoryToggles: some View {
        let columns = [GridItem(.adaptive(minimum: 140), alignment: .leading)]
        return LazyVGrid(columns: columns, alignment: .leading) {
            ForEach(MediaCategory.allCases) { category in
                Toggle(category.title, isOn: binding(category))
            }
        }
    }

    private func binding(_ category: MediaCategory) -> Binding<Bool> {
        Binding(
            get: { categories.contains(category) },
            set: { enabled in
                if enabled { categories.insert(category) } else { categories.remove(category) }
            }
        )
    }

    private func transfer() {
        guard !model.busy, let sourceID, let destinationID,
            let source = model.state.libraries.first(where: { $0.id == sourceID }),
            let destination = model.state.libraries.first(where: { $0.id == destinationID })
        else { return }
        let chosen = categories
        let clash = clash
        model.busy = true
        let sourcePath = source.path
        let destinationPath = destination.path
        Task.detached {
            do {
                let items = try ContentLibrary.scan(root: URL(fileURLWithPath: sourcePath))
                let paths = items.filter { chosen.contains($0.category) }.map(\.relativePath)
                let report = try Transfer.copy(
                    from: URL(fileURLWithPath: sourcePath),
                    to: URL(fileURLWithPath: destinationPath),
                    relativePaths: paths,
                    clash: clash
                )
                await model.finishTransfer(report)
            } catch {
                await model.failTransfer(error)
            }
        }
    }
}

struct BackupPane: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Backups").font(.title2)
            Text(model.state.backupRoot).font(.caption).textSelection(.enabled)
            HStack {
                Button("Change Store") {
                    if let url = chooseFolder(create: true) { model.setBackupRoot(url) }
                }
                .disabled(model.busy)
                Button("Back Up Selected Library") { model.backupSelectedLibrary() }
                    .disabled(model.selectedLibrary?.kind != .content)
            }
            List(model.backups) { manifest in
                VStack(alignment: .leading, spacing: 4) {
                    Text(manifest.label).font(.headline)
                    Text(manifest.created.formatted(date: .abbreviated, time: .shortened))
                        .font(.caption)
                    Text("\(manifest.changedCount) changed, \(manifest.unchangedCount) unchanged, \(manifest.deletedCount) removed")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    HStack {
                        Button("Restore") {
                            if let url = chooseFolder(create: true) {
                                model.restore(manifest: manifest, to: url)
                            }
                        }
                        Button("Delete") {
                            if confirmDelete("Delete this backup? Files still used by another backup stay stored.") {
                                model.deleteBackup(manifest)
                            }
                        }
                    }
                }
                .padding(.vertical, 4)
            }
        }
    }
}

struct SchedulePane: View {
    @ObservedObject var model: AppModel
    @State private var libraryPath = ""
    @State private var interval: BackupInterval = .daily
    @State private var hour = 2
    @State private var minute = 0
    @State private var weekday = 1

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Scheduled backups").font(.title2)
            Text("Schedules run while AnyTrans is open.")
                .foregroundStyle(.secondary)
            List(model.state.schedules) { schedule in
                HStack {
                    Toggle("", isOn: enabled(schedule))
                        .labelsHidden()
                    VStack(alignment: .leading) {
                        Text(URL(fileURLWithPath: schedule.libraryPath).lastPathComponent)
                        Text(description(schedule)).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("Remove") { model.removeSchedule(schedule.id) }
                }
            }
            Picker("Library", selection: $libraryPath) {
                Text("Choose").tag("")
                ForEach(model.state.libraries.filter { $0.kind == .content }) { library in
                    Text(library.name).tag(library.path)
                }
            }
            Picker("Repeat", selection: $interval) {
                Text("Hourly").tag(BackupInterval.hourly)
                Text("Daily").tag(BackupInterval.daily)
                Text("Weekly").tag(BackupInterval.weekly)
            }
            if interval != .hourly {
                Stepper("Hour \(hour)", value: $hour, in: 0...23)
            }
            Stepper("Minute \(minute)", value: $minute, in: 0...59)
            if interval == .weekly {
                Picker("Day", selection: $weekday) {
                    ForEach(1...7, id: \.self) { day in
                        Text(BackupSchedule.weekdayLabels[day - 1]).tag(day)
                    }
                }
            }
            HStack {
                Button("Add Schedule") { add() }
                    .disabled(libraryPath.isEmpty)
                Button("Run Due Now") { model.runDue() }
            }
            Spacer()
        }
    }

    private func enabled(_ schedule: BackupSchedule) -> Binding<Bool> {
        Binding(
            get: { schedule.enabled },
            set: { model.setSchedule(schedule.id, enabled: $0) }
        )
    }

    private func description(_ schedule: BackupSchedule) -> String {
        switch schedule.interval {
        case .hourly: "Hourly at :\(String(format: "%02d", schedule.minute))"
        case .daily: "Daily at \(schedule.hour):\(String(format: "%02d", schedule.minute))"
        case .weekly: "\(schedule.weekdayLabel) at \(schedule.hour):\(String(format: "%02d", schedule.minute))"
        }
    }

    private func add() {
        model.addSchedule(
            BackupSchedule(
                libraryPath: libraryPath,
                interval: interval,
                minute: minute,
                hour: hour,
                weekday: weekday
            )
        )
    }
}

struct ToolsPane: View {
    @ObservedObject var model: AppModel
    @State private var libraryID: UUID?
    @State private var format: ImageFormat = .jpeg
    @State private var audioPath = ""
    @State private var start = "0"
    @State private var duration = "30"
    @State private var ringtoneMessage = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Convert and ringtones").font(.title2)
            GroupBox("HEIC and JXL to JPEG or PNG") {
                VStack(alignment: .leading) {
                    Picker("Library", selection: $libraryID) {
                        Text("Choose").tag(Optional<UUID>.none)
                        ForEach(model.state.libraries.filter { $0.kind == .content }) { library in
                            Text(library.name).tag(Optional(library.id))
                        }
                    }
                    Picker("Format", selection: $format) {
                        Text("JPEG").tag(ImageFormat.jpeg)
                        Text("PNG").tag(ImageFormat.png)
                    }
                    Button("Convert") { convert() }
                        .disabled(libraryID == nil)
                }
                .padding(4)
            }
            GroupBox("Ringtone, 30 seconds at most") {
                VStack(alignment: .leading) {
                    HStack {
                        Text(audioPath.isEmpty ? "No audio file" : audioPath).lineLimit(1)
                        Button("Choose Audio") {
                            if let url = chooseFile(extensions: ["m4a", "mp3", "aac", "wav", "aiff"]) {
                                audioPath = url.path
                            }
                        }
                    }
                    TextField("Start seconds", text: $start)
                    TextField("Duration seconds", text: $duration)
                    Button("Make Ringtone") { makeRingtone() }
                        .disabled(audioPath.isEmpty)
                    if !ringtoneMessage.isEmpty {
                        Text(ringtoneMessage).font(.caption)
                    }
                }
                .padding(4)
            }
            Spacer()
        }
    }

    private func convert() {
        guard let libraryID,
            let library = model.state.libraries.first(where: { $0.id == libraryID })
        else { return }
        model.convert(library: library, format: format)
    }

    private func makeRingtone() {
        guard let startValue = Double(start), let durationValue = Double(duration) else {
            ringtoneMessage = "Start and duration need to be numbers."
            return
        }
        guard let outputDirectory = chooseFolder(create: true) else { return }
        let input = URL(fileURLWithPath: audioPath)
        let name = input.deletingPathExtension().lastPathComponent
        let output = outputDirectory.appendingPathComponent("\(name).m4r")
        ringtoneMessage = "Making the ringtone…"
        Task {
            do {
                try await RingtoneExporter.export(
                    input: input, output: output, start: startValue, duration: durationValue
                )
                ringtoneMessage = "Saved \(output.path)"
            } catch {
                ringtoneMessage = error.localizedDescription
            }
        }
    }
}
