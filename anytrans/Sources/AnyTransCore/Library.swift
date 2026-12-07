import Foundation

public struct MediaItem: Equatable, Sendable, Identifiable {
    public var relativePath: String
    public var category: MediaCategory
    public var byteCount: Int64
    public var modified: Date

    public init(relativePath: String, category: MediaCategory, byteCount: Int64, modified: Date) {
        self.relativePath = relativePath
        self.category = category
        self.byteCount = byteCount
        self.modified = modified
    }

    public var id: String { relativePath }

    public var name: String {
        URL(fileURLWithPath: relativePath).lastPathComponent
    }
}

public enum ContentLibrary {
    public static func scan(root: URL) throws -> [MediaItem] {
        let root = root.resolvingSymlinksInPath().standardizedFileURL
        guard try root.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true else {
            throw AnyTransError(message: "not a directory: \(root.path)")
        }
        let keys: Set<URLResourceKey> = [
            .isSymbolicLinkKey, .isRegularFileKey, .fileSizeKey, .contentModificationDateKey,
        ]
        var enumerationError: Error?
        guard let enumerator = FileManager.default.enumerator(
            at: root,
            includingPropertiesForKeys: Array(keys),
            options: [.skipsHiddenFiles],
            errorHandler: { _, error in
                enumerationError = error
                return false
            }
        ) else {
            throw AnyTransError(message: "cannot read \(root.path)")
        }
        var items = [MediaItem]()
        for case let url as URL in enumerator {
            let values = try url.resourceValues(forKeys: keys)
            if values.isSymbolicLink == true {
                continue
            }
            if values.isRegularFile != true {
                continue
            }
            guard let relative = PathSafety.relative(from: root, to: url) else {
                continue
            }
            items.append(
                MediaItem(
                    relativePath: relative,
                    category: classify(relativePath: relative),
                    byteCount: Int64(values.fileSize ?? 0),
                    modified: values.contentModificationDate ?? Date(timeIntervalSince1970: 0)
                )
            )
        }
        if let enumerationError { throw enumerationError }
        return items.sorted { $0.relativePath < $1.relativePath }
    }
}
