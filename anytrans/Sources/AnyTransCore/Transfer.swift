import Foundation

public enum ClashPolicy: String, Codable, CaseIterable, Sendable {
    case rename
    case skip
    case replace
}

public struct TransferReport: Equatable, Sendable {
    public var copied: Int
    public var copiedBytes: Int64
    public var skipped: Int
    public var converted: Int
    public var failures: [String]

    public init(
        copied: Int = 0,
        copiedBytes: Int64 = 0,
        skipped: Int = 0,
        converted: Int = 0,
        failures: [String] = []
    ) {
        self.copied = copied
        self.copiedBytes = copiedBytes
        self.skipped = skipped
        self.converted = converted
        self.failures = failures
    }
}

public enum Transfer {
    public static func copy(
        from sourceRoot: URL,
        to destinationRoot: URL,
        relativePaths: [String],
        clash: ClashPolicy = .rename
    ) throws -> TransferReport {
        try FileManager.default.createDirectory(at: destinationRoot, withIntermediateDirectories: true)
        var report = TransferReport()
        for relative in relativePaths {
            do {
                let source = try PathSafety.resolve(root: sourceRoot, relativePath: relative)
                try requireRegularFile(source)
                let category = classify(relativePath: relative)
                let name = URL(fileURLWithPath: relative).lastPathComponent
                let folder = try PathSafety.resolve(root: destinationRoot, relativePath: category.folderName)
                let sourceHash = try SHA256.hex(ofFile: source)
                guard let destination = try place(
                    name: name, in: folder, sourceHash: sourceHash, clash: clash
                ) else {
                    report.skipped += 1
                    continue
                }
                try copyRegularFile(from: source, to: destination, replacing: clash == .replace)
                let size = (try FileManager.default.attributesOfItem(atPath: destination.path)[.size] as? NSNumber)?
                    .int64Value ?? 0
                report.copied += 1
                report.copiedBytes += size
            } catch {
                report.failures.append("\(relative): \(error)")
            }
        }
        return report
    }

    static func place(name: String, in directory: URL, sourceHash: String, clash: ClashPolicy) throws -> URL? {
        let candidate = try PathSafety.resolve(root: directory, relativePath: name)
        if !FileManager.default.fileExists(atPath: candidate.path) {
            return candidate
        }
        if clash == .skip {
            return nil
        }
        let candidateType = try FileManager.default.attributesOfItem(atPath: candidate.path)[.type] as? FileAttributeType
        if candidateType == .typeRegular, try SHA256.hex(ofFile: candidate) == sourceHash {
            return nil
        }
        if clash == .replace {
            try requireRegularFile(candidate)
            return candidate
        }
        let ext = candidate.pathExtension
        let stem = candidate.deletingPathExtension().lastPathComponent
        for number in 2...1000 {
            let renamed = ext.isEmpty ? "\(stem) \(number)" : "\(stem) \(number).\(ext)"
            let url = try PathSafety.resolve(root: directory, relativePath: renamed)
            if !FileManager.default.fileExists(atPath: url.path) {
                return url
            }
            let type = try FileManager.default.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType
            if type == .typeRegular, try SHA256.hex(ofFile: url) == sourceHash {
                return nil
            }
        }
        throw AnyTransError(message: "too many copies of \(name)")
    }
}

func requireRegularFile(_ url: URL) throws {
    let type = try FileManager.default.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType
    guard type == .typeRegular else {
        throw AnyTransError(message: "expected a regular file at \(url.path)")
    }
}

func copyRegularFile(from source: URL, to destination: URL, replacing: Bool) throws {
    let manager = FileManager.default
    let folder = destination.deletingLastPathComponent()
    try requireRegularFile(source)
    try manager.createDirectory(at: folder, withIntermediateDirectories: true)
    guard replacing, manager.fileExists(atPath: destination.path) else {
        try manager.copyItem(at: source, to: destination)
        return
    }
    try requireRegularFile(destination)
    let staged = folder.appendingPathComponent(".anytrans-\(UUID().uuidString)")
    defer { try? manager.removeItem(at: staged) }
    try manager.copyItem(at: source, to: staged)
    // A same-directory rename replaces a file atomically and refuses to replace a directory.
    guard rename(staged.path, destination.path) == 0 else {
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
}

public func deleteItems(root: URL, relativePaths: [String]) throws -> Int {
    var removed = 0
    for relative in relativePaths {
        let url = try PathSafety.resolve(root: root, relativePath: relative)
        if FileManager.default.fileExists(atPath: url.path) {
            try requireRegularFile(url)
            try FileManager.default.removeItem(at: url)
            removed += 1
        }
    }
    return removed
}
