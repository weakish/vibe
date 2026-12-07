import Foundation

public enum BXPaths {
    public static func stateFile(home: String) -> String {
        joinPath(home, "Library/Application Support/BX/state.json")
    }

    public static func launcherRule(home: String, id: String) -> String {
        joinPath(home, ".bx/launchers/\(id)/bxignore")
    }

    public static func globalRule(home: String) -> String {
        joinPath(home, ".bxignore")
    }

    public static func profileFile(home: String, id: String) -> String {
        joinPath(home, "Library/Application Support/BX/profiles/\(id).sb")
    }

    public static func commandScript(home: String, id: String) -> String {
        joinPath(home, "Library/Application Support/BX/commands/\(id).command")
    }
}

public enum StateStoreError: Error, Equatable {
    case corrupt
    case unsafeID(String)
}

public enum StateStore {
    public static func load(from path: String) throws -> AppState {
        guard FileManager.default.fileExists(atPath: path) else { return .empty() }
        let data = try Data(contentsOf: URL(fileURLWithPath: path))
        do {
            let state = try JSONDecoder.bx().decode(AppState.self, from: data)
            for launcher in state.launchers where !isSafeLauncherID(launcher.id) {
                throw StateStoreError.unsafeID(launcher.id)
            }
            return state
        } catch let error as StateStoreError {
            throw error
        } catch {
            throw StateStoreError.corrupt
        }
    }

    public static func save(_ state: AppState, to path: String) throws {
        for launcher in state.launchers where !isSafeLauncherID(launcher.id) {
            throw StateStoreError.unsafeID(launcher.id)
        }
        let directory = parentPath(path)
        try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(state)
        let url = URL(fileURLWithPath: path)
        try data.write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
    }
}

extension JSONDecoder {
    static func bx() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }
}
