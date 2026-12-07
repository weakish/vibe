import Foundation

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
        let directory = base.appendingPathComponent("MenubarX", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return fileURL(in: directory)
    }

    public static func load(from url: URL) throws -> AppState {
        guard FileManager.default.fileExists(atPath: url.path) else {
            return AppState.fresh()
        }
        let data = try Data(contentsOf: url)
        do {
            return try JSONDecoder().decode(AppState.self, from: data)
        } catch {
            throw StateStoreError.corrupt
        }
    }

    public static func save(_ state: AppState, to url: URL) throws {
        let directory = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(state)
        try data.write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
}
