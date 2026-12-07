import Foundation

public struct BackupFile: Codable, Equatable, Sendable {
    public var relativePath: String
    public var sha256: String
    public var byteCount: Int64
    public var modified: Date

    public init(relativePath: String, sha256: String, byteCount: Int64, modified: Date) {
        self.relativePath = relativePath
        self.sha256 = sha256
        self.byteCount = byteCount
        self.modified = modified
    }
}

public struct BackupManifest: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var created: Date
    public var parentID: String?
    public var libraryPath: String
    public var files: [BackupFile]
    public var changedCount: Int
    public var unchangedCount: Int
    public var deletedCount: Int

}

public struct BackupStore {
    public let root: URL

    public init(root: URL) throws {
        self.root = root
        try FileManager.default.createDirectory(at: blobsRoot, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: manifestsRoot, withIntermediateDirectories: true)
    }

    public func createBackup(library: URL, label: String, now: Date = Date()) throws -> BackupManifest {
        try assertSeparate(library: library)
        let items = try ContentLibrary.scan(root: library)
        let libraryPath = library.resolvingSymlinksInPath().standardizedFileURL.path
        let parent = try latestManifest(libraryPath: libraryPath)
        var previous = [String: String]()
        for file in parent?.files ?? [] {
            guard previous.updateValue(file.sha256, forKey: file.relativePath) == nil else {
                throw AnyTransError(message: "duplicate backup path: \(file.relativePath)")
            }
        }
        var files = [BackupFile]()
        var changed = 0
        var unchanged = 0
        for item in items {
            let url = try PathSafety.resolve(root: library, relativePath: item.relativePath)
            let digest = try SHA256.hex(ofFile: url)
            try storeBlob(of: url, digest: digest)
            files.append(
                BackupFile(
                    relativePath: item.relativePath,
                    sha256: digest,
                    byteCount: item.byteCount,
                    modified: item.modified
                )
            )
            if previous[item.relativePath] == digest {
                unchanged += 1
            } else {
                changed += 1
            }
        }
        let currentPaths = Set(files.map(\.relativePath))
        let deleted = previous.keys.filter { !currentPaths.contains($0) }.count
        let manifest = BackupManifest(
            id: UUID().uuidString,
            label: label,
            created: now,
            parentID: parent?.id,
            libraryPath: libraryPath,
            files: files,
            changedCount: changed,
            unchangedCount: unchanged,
            deletedCount: deleted
        )
        try write(manifest)
        return manifest
    }

    public func listBackups() throws -> [BackupManifest] {
        let urls = try FileManager.default.contentsOfDirectory(
            at: manifestsRoot,
            includingPropertiesForKeys: nil
        ).filter { $0.pathExtension == "json" }
        let manifests = try urls.map { url in
            try decoder.decode(BackupManifest.self, from: Data(contentsOf: url))
        }
        return manifests.sorted { $0.created > $1.created }
    }

    public func restore(_ id: String, to destination: URL, paths: Set<String>? = nil) throws -> TransferReport {
        let manifest = try manifest(id: id)
        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
        var report = TransferReport()
        for file in manifest.files where paths == nil || paths?.contains(file.relativePath) == true {
            let blob = try blobURL(for: file.sha256)
            guard FileManager.default.fileExists(atPath: blob.path) else {
                throw AnyTransError(message: "backup is missing \(file.relativePath)")
            }
            let destinationURL = try PathSafety.resolve(root: destination, relativePath: file.relativePath)
            try copyRegularFile(from: blob, to: destinationURL, replacing: true)
            report.copied += 1
            report.copiedBytes += file.byteCount
        }
        return report
    }

    public func deleteBackup(id: String) throws {
        let url = try manifestURL(id: id)
        if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
        try collectGarbage()
    }

    private var blobsRoot: URL { root.appendingPathComponent("blobs", isDirectory: true) }
    private var manifestsRoot: URL { root.appendingPathComponent("manifests", isDirectory: true) }

    private var encoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return encoder
    }

    private var decoder: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let value = try decoder.singleValueContainer()
            if let legacy = try? value.decode(String.self),
                let date = ISO8601DateFormatter().date(from: legacy) {
                return date
            }
            return Date(timeIntervalSinceReferenceDate: try value.decode(Double.self))
        }
        return decoder
    }

    private func assertSeparate(library: URL) throws {
        let libraryPath = library.resolvingSymlinksInPath().standardizedFileURL.path
        let storePath = root.resolvingSymlinksInPath().standardizedFileURL.path
        if libraryPath == storePath || libraryPath == "/" || storePath == "/"
            || libraryPath.hasPrefix(storePath + "/") || storePath.hasPrefix(libraryPath + "/") {
            throw AnyTransError(message: "the library and the backup store must be different folders")
        }
    }

    private func latestManifest(libraryPath: String) throws -> BackupManifest? {
        try listBackups()
            .filter { $0.libraryPath == libraryPath }
            .max { $0.created < $1.created }
    }

    private func manifestURL(id: String) throws -> URL {
        try PathSafety.resolve(root: manifestsRoot, relativePath: "\(id).json")
    }

    private func manifest(id: String) throws -> BackupManifest {
        let url = try manifestURL(id: id)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw AnyTransError(message: "no backup \(id)")
        }
        return try decoder.decode(BackupManifest.self, from: Data(contentsOf: url))
    }

    private func write(_ manifest: BackupManifest) throws {
        let url = manifestsRoot.appendingPathComponent("\(manifest.id).json")
        try encoder.encode(manifest).write(to: url, options: .atomic)
    }

    private func blobURL(for digest: String) throws -> URL {
        guard digest.utf8.count == 64, digest.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            throw AnyTransError(message: "invalid backup file digest")
        }
        let prefix = String(digest.prefix(2))
        return try PathSafety.resolve(root: root, relativePath: "blobs/\(prefix)/\(digest)")
    }

    private func storeBlob(of url: URL, digest: String) throws {
        let destination = try blobURL(for: digest)
        if FileManager.default.fileExists(atPath: destination.path) {
            return
        }
        try FileManager.default.createDirectory(
            at: destination.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try FileManager.default.copyItem(at: url, to: destination)
    }

    private func collectGarbage() throws {
        let referenced = Set(try listBackups().flatMap { $0.files.map(\.sha256) })
        guard let enumerator = FileManager.default.enumerator(
            at: blobsRoot,
            includingPropertiesForKeys: [.isRegularFileKey]
        ) else {
            return
        }
        for case let url as URL in enumerator {
            let values = try url.resourceValues(forKeys: [.isRegularFileKey])
            if values.isRegularFile == true && !referenced.contains(url.lastPathComponent) {
                try FileManager.default.removeItem(at: url)
            }
        }
    }
}
