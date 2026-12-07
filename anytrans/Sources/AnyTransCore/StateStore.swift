import Foundation

public enum LibraryKind: String, Codable, Equatable, Sendable {
    case content
    case itunesBackup
}

public struct LibraryRecord: Codable, Equatable, Sendable, Identifiable {
    public var id: UUID
    public var name: String
    public var path: String
    public var kind: LibraryKind

    public init(id: UUID = UUID(), name: String, path: String, kind: LibraryKind) {
        self.id = id
        self.name = name
        self.path = path
        self.kind = kind
    }
}

public struct AppState: Codable, Equatable, Sendable {
    public var libraries: [LibraryRecord]
    public var backupRoot: String
    public var schedules: [BackupSchedule]

    public init(libraries: [LibraryRecord], backupRoot: String, schedules: [BackupSchedule]) {
        self.libraries = libraries
        self.backupRoot = backupRoot
        self.schedules = schedules
    }

    public static func fresh(backupRoot: String) -> AppState {
        AppState(libraries: [], backupRoot: backupRoot, schedules: [])
    }
}

public enum StateStoreError: Error, Equatable {
    case corrupt
}

public enum StateStore {
    public static func fileURL(in directory: URL) -> URL {
        directory.appendingPathComponent("state.json")
    }

    public static func applicationSupportURL() throws -> URL {
        let base = try FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let directory = base.appendingPathComponent("AnyTrans", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return fileURL(in: directory)
    }

    public static func load(from url: URL) throws -> AppState {
        guard FileManager.default.fileExists(atPath: url.path) else {
            let root = url.deletingLastPathComponent().appendingPathComponent("Backups").path
            return AppState.fresh(backupRoot: root)
        }
        let data = try Data(contentsOf: url)
        do {
            return try decoder.decode(AppState.self, from: data)
        } catch {
            throw StateStoreError.corrupt
        }
    }

    public static func save(_ state: AppState, to url: URL) throws {
        let directory = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try encoder.encode(state)
        try data.write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }

    public static func insertLibrary(_ record: LibraryRecord, into state: inout AppState) throws {
        let path = URL(fileURLWithPath: record.path).standardizedFileURL.path
        if state.libraries.contains(where: { URL(fileURLWithPath: $0.path).standardizedFileURL.path == path }) {
            throw AnyTransError(message: "that folder is already in the library list")
        }
        var stored = record
        stored.path = path
        state.libraries.append(stored)
    }
}

private let encoder: JSONEncoder = {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    encoder.dateEncodingStrategy = .iso8601
    return encoder
}()

private let decoder: JSONDecoder = {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    return decoder
}()
