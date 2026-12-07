import AnyTransCore
import Combine
import Foundation

@MainActor
final class AppModel: ObservableObject {
    @Published var state: AppState
    @Published var selectedLibraryID: UUID?
    @Published var contentItems: [MediaItem] = []
    @Published var backupCatalog: ITunesBackupCatalog?
    @Published var backupEncrypted = false
    @Published var selection: Set<String> = []
    @Published var backups: [BackupManifest] = []
    @Published var busy = false
    @Published var status = "Add a device folder or a Finder backup."
    @Published var errorMessage: String?

    private var stateURL: URL?
    private var timer: Timer?
    private var loadedLibraryID: UUID?

    init() {
        do {
            let url = try StateStore.applicationSupportURL()
            stateURL = url
            state = try StateStore.load(from: url)
        } catch {
            stateURL = nil
            state = AppState.fresh(backupRoot: NSTemporaryDirectory())
            errorMessage = error.localizedDescription
        }
    }

    var selectedLibrary: LibraryRecord? {
        state.libraries.first { $0.id == selectedLibraryID }
    }

    func startScheduleTimer() {
        timer?.invalidate()
        let timer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.runDue()
            }
        }
        self.timer = timer
        reloadBackups()
        runDue()
    }

    func add(url: URL) {
        guard !busy else { return }
        let inspection = inspectDirectory(url)
        let record = LibraryRecord(
            name: inspection?.title ?? url.lastPathComponent,
            path: url.path,
            kind: inspection?.kind ?? .content
        )
        do {
            try StateStore.insertLibrary(record, into: &state)
            try persist()
            selectedLibraryID = record.id
            status = "Added \(record.name)."
            refresh()
        } catch {
            failNow(error)
        }
    }

    func removeSelectedLibrary() {
        guard !busy, let id = selectedLibraryID else { return }
        state.libraries.removeAll { $0.id == id }
        selectedLibraryID = state.libraries.last?.id
        contentItems = []
        backupCatalog = nil
        selection = []
        do {
            try persist()
            refresh()
        } catch {
            failNow(error)
        }
    }

    func refresh(keepStatus: Bool = false) {
        guard !busy else { return }
        if loadedLibraryID != selectedLibraryID || selectedLibrary == nil {
            contentItems = []
            backupCatalog = nil
            backupEncrypted = false
            selection = []
            loadedLibraryID = nil
        }
        guard let library = selectedLibrary else { return }
        busy = true
        if !keepStatus {
            errorMessage = nil
        }
        let path = library.path
        let kind = library.kind
        Task.detached {
            do {
                let url = URL(fileURLWithPath: path)
                if kind == .itunesBackup {
                    if try backupIsEncrypted(at: url) {
                        let info = try deviceInfo(at: url)
                        await self.showEncrypted(info, libraryID: library.id, keepStatus: keepStatus)
                        return
                    }
                    let catalog = try ITunesBackup.open(at: url)
                    await self.showBackup(catalog, libraryID: library.id, keepStatus: keepStatus)
                } else {
                    let items = try ContentLibrary.scan(root: url)
                    await self.showContent(items, libraryID: library.id, keepStatus: keepStatus)
                }
            } catch {
                await self.failRefresh(error, libraryID: library.id)
            }
        }
    }

    func finishTransfer(_ report: TransferReport) {
        busy = false
        status = "Copied \(report.copied), skipped \(report.skipped). \(report.failures.count) failed."
        errorMessage = report.failures.first
        refresh(keepStatus: true)
    }

    func failTransfer(_ error: Error) {
        fail(error)
    }

    func exportContent(to destination: URL, clash: ClashPolicy) {
        guard let library = selectedLibrary, library.kind == .content, loadedLibraryID == library.id else { return }
        let paths = resolvedSelection(in: contentItems.map(\.relativePath))
        guard !paths.isEmpty else {
            status = "Select files to export."
            return
        }
        runReportingFailures {
            let report = try Transfer.copy(
                from: URL(fileURLWithPath: library.path),
                to: destination,
                relativePaths: paths,
                clash: clash
            )
            return ("Copied \(report.copied), skipped \(report.skipped). \(report.failures.count) failed.", report.failures)
        }
    }

    func extractBackup(categories: Set<MediaCategory>, to destination: URL) {
        guard let library = selectedLibrary, library.kind == .itunesBackup,
            loadedLibraryID == library.id, !backupEncrypted else { return }
        let ids = selection.isEmpty ? nil : selection
        let path = library.path
        runReportingFailures {
            let report = try ITunesBackup.extract(
                at: URL(fileURLWithPath: path),
                to: destination,
                categories: categories,
                fileIDs: ids
            )
            return (
                "Extracted \(report.copied) files, \(report.messagesExported) messages, \(report.contactsExported) contacts.",
                report.notes
            )
        }
    }

    func deleteSelectedFiles() {
        guard let library = selectedLibrary, library.kind == .content, loadedLibraryID == library.id else { return }
        let paths = contentItems.map(\.relativePath).filter { selection.contains($0) }
        guard !paths.isEmpty else { return }
        let root = library.path
        run {
            let count = try deleteItems(root: URL(fileURLWithPath: root), relativePaths: paths)
            return "Deleted \(count) files."
        }
    }

    func backupSelectedLibrary() {
        guard let library = selectedLibrary, library.kind == .content else { return }
        let path = library.path
        let label = library.name
        let root = state.backupRoot
        run {
            let store = try BackupStore(root: URL(fileURLWithPath: root))
            let manifest = try store.createBackup(library: URL(fileURLWithPath: path), label: label)
            return "Backed up \(manifest.changedCount) changed and \(manifest.unchangedCount) unchanged files."
        }
    }

    func restore(manifest: BackupManifest, to destination: URL) {
        let root = state.backupRoot
        let id = manifest.id
        run {
            let store = try BackupStore(root: URL(fileURLWithPath: root))
            let report = try store.restore(id, to: destination)
            return "Restored \(report.copied) files."
        }
    }

    func deleteBackup(_ manifest: BackupManifest) {
        let root = state.backupRoot
        let id = manifest.id
        run {
            let store = try BackupStore(root: URL(fileURLWithPath: root))
            try store.deleteBackup(id: id)
            return "Deleted the backup."
        }
    }

    func setBackupRoot(_ url: URL) {
        guard !busy else { return }
        state.backupRoot = url.path
        do {
            try persist()
            reloadBackups()
            status = "Backup store is \(url.path)."
        } catch {
            failNow(error)
        }
    }

    func addSchedule(_ schedule: BackupSchedule) {
        do {
            try validate(schedule)
            state.schedules.append(schedule)
            try persist()
            status = "Schedule saved."
        } catch {
            failNow(error)
        }
    }

    func removeSchedule(_ id: UUID) {
        state.schedules.removeAll { $0.id == id }
        do {
            try persist()
        } catch {
            failNow(error)
        }
    }

    func setSchedule(_ id: UUID, enabled: Bool) {
        guard let index = state.schedules.firstIndex(where: { $0.id == id }) else { return }
        state.schedules[index].enabled = enabled
        do {
            try persist()
        } catch {
            failNow(error)
        }
    }

    func runDue() {
        guard !busy else { return }
        busy = true
        let snapshot = state
        let now = Date()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        Task.detached {
            var mutable = snapshot
            do {
                let report = try runDueBackups(state: &mutable, now: now, calendar: calendar)
                await self.finishDue(schedules: mutable.schedules, report: report)
            } catch {
                await self.fail(error)
            }
        }
    }

    func convert(library: LibraryRecord, format: ImageFormat) {
        guard let tool = defaultImageTool() else {
            errorMessage = "Install a converter. macOS includes sips."
            return
        }
        let path = library.path
        runReportingFailures {
            let root = URL(fileURLWithPath: path)
            let items = try ContentLibrary.scan(root: root)
            let report = convertImages(
                in: root, items: items, format: format, transcoder: CommandImageTranscoder(tool: tool)
            )
            return ("Converted \(report.converted) photos. \(report.failures.count) failed.", report.failures)
        }
    }

    func discover() {
        guard !busy else { return }
        let volumes = FileManager.default.mountedVolumeURLs(includingResourceValuesForKeys: nil) ?? []
        let mobileSync = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/MobileSync/Backup")
        let found = discoverDevices(volumeRoots: volumes, backupRoot: mobileSync)
        var added = 0
        for device in found {
            let record = LibraryRecord(
                name: device.inspection.title,
                path: device.path,
                kind: device.inspection.kind
            )
            if (try? StateStore.insertLibrary(record, into: &state)) != nil {
                added += 1
            }
        }
        do {
            try persist()
            status = added == 0 ? "No new devices." : "Added \(added) devices."
            refresh()
        } catch {
            failNow(error)
        }
    }

    private func resolvedSelection(in all: [String]) -> [String] {
        selection.isEmpty ? all : all.filter { selection.contains($0) }
    }

    private func run(_ work: @escaping @Sendable () throws -> String) {
        runReportingFailures { (try work(), []) }
    }

    private func runReportingFailures(_ work: @escaping @Sendable () throws -> (String, [String])) {
        guard !busy else { return }
        busy = true
        errorMessage = nil
        Task.detached {
            do {
                let (message, failures) = try work()
                await self.succeed(message, failure: failures.first)
            } catch {
                await self.fail(error)
            }
        }
    }

    private func showContent(_ items: [MediaItem], libraryID: UUID, keepStatus: Bool) {
        guard finishRefresh(libraryID: libraryID, keepStatus: keepStatus) else { return }
        contentItems = items
        backupCatalog = nil
        backupEncrypted = false
        selection = []
        if !keepStatus {
            status = "\(items.count) files."
        }
    }

    private func showBackup(_ catalog: ITunesBackupCatalog, libraryID: UUID, keepStatus: Bool) {
        guard finishRefresh(libraryID: libraryID, keepStatus: keepStatus) else { return }
        backupCatalog = catalog
        contentItems = []
        backupEncrypted = false
        selection = []
        if !keepStatus {
            status = "\(catalog.info.name) · \(catalog.entries.count) files · \(catalog.apps.count) apps."
        }
    }

    private func showEncrypted(_ info: BackupDeviceInfo, libraryID: UUID, keepStatus: Bool) {
        guard finishRefresh(libraryID: libraryID, keepStatus: keepStatus) else { return }
        backupCatalog = nil
        contentItems = []
        backupEncrypted = true
        selection = []
        if !keepStatus {
            status = "\(info.name) is an encrypted Finder backup."
        }
    }

    private func finishRefresh(libraryID: UUID, keepStatus: Bool) -> Bool {
        busy = false
        guard selectedLibraryID == libraryID else {
            refresh(keepStatus: keepStatus)
            return false
        }
        loadedLibraryID = libraryID
        return true
    }

    private func succeed(_ message: String, failure: String?) {
        busy = false
        status = message
        errorMessage = failure
        reloadBackups()
        refresh(keepStatus: true)
    }

    private func finishDue(schedules: [BackupSchedule], report: ScheduledBackupReport) {
        for schedule in schedules {
            guard let index = state.schedules.firstIndex(where: { $0.id == schedule.id }) else { continue }
            state.schedules[index].lastRun = schedule.lastRun
        }
        do {
            try persist()
        } catch {
            errorMessage = error.localizedDescription
        }
        busy = false
        if !report.manifests.isEmpty {
            status = "Scheduled \(report.manifests.count) backups."
        }
        if let failure = report.failures.first {
            errorMessage = failure
        }
        reloadBackups()
        if selectedLibraryID != loadedLibraryID {
            refresh(keepStatus: true)
        }
    }

    private func fail(_ error: Error) {
        busy = false
        errorMessage = error.localizedDescription
        status = "Failed."
    }

    private func failRefresh(_ error: Error, libraryID: UUID) {
        guard finishRefresh(libraryID: libraryID, keepStatus: true) else { return }
        loadedLibraryID = nil
        contentItems = []
        backupCatalog = nil
        backupEncrypted = false
        selection = []
        fail(error)
    }

    private func failNow(_ error: Error) {
        errorMessage = error.localizedDescription
    }

    private func reloadBackups() {
        do {
            let store = try BackupStore(root: URL(fileURLWithPath: state.backupRoot))
            backups = try store.listBackups()
        } catch {
            backups = []
            failNow(error)
        }
    }

    private func persist() throws {
        guard let stateURL else {
            throw AnyTransError(message: "cannot save application state")
        }
        try StateStore.save(state, to: stateURL)
    }
}
