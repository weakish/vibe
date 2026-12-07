import Foundation
import DeskMopCore

enum Support {
    static func directory() throws -> URL {
        try FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        ).appendingPathComponent("DeskMop", isDirectory: true)
    }
}

enum JournalStore {
    private static func file() throws -> URL {
        try Support.directory().appendingPathComponent("stage-journal.json")
    }

    static func load() throws -> StageJournal? {
        do {
            let data = try Data(contentsOf: file())
            return try JSONDecoder().decode(StageJournal.self, from: data)
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        }
    }

    static func save(_ journal: StageJournal) throws {
        let file = try file()
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(journal).write(to: file, options: .atomic)
    }

    static func clear() throws {
        do {
            try FileManager.default.removeItem(at: file())
        } catch CocoaError.fileNoSuchFile {
            return
        }
    }
}

enum ConfigStore {
    private static let key = "stageConfig"

    static func load() -> StageConfig {
        guard let data = UserDefaults.standard.data(forKey: key),
              let config = try? JSONDecoder().decode(StageConfig.self, from: data) else {
            return .idle
        }
        return config
    }

    static func save(_ config: StageConfig) throws {
        let data = try JSONEncoder().encode(config)
        UserDefaults.standard.set(data, forKey: key)
    }
}
