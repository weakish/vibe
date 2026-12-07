import Foundation

public struct DirectoryInspection: Equatable, Sendable {
    public var kind: LibraryKind
    public var title: String
    public var encrypted: Bool

    public init(kind: LibraryKind, title: String, encrypted: Bool) {
        self.kind = kind
        self.title = title
        self.encrypted = encrypted
    }
}

public struct DiscoveredDirectory: Equatable, Sendable {
    public var path: String
    public var inspection: DirectoryInspection

    public init(path: String, inspection: DirectoryInspection) {
        self.path = path
        self.inspection = inspection
    }
}

public func inspectDirectory(_ url: URL) -> DirectoryInspection? {
    let info = url.appendingPathComponent("Info.plist")
    let database = url.appendingPathComponent("Manifest.db")
    if FileManager.default.fileExists(atPath: info.path),
        FileManager.default.fileExists(atPath: database.path) {
        let title = (try? deviceInfo(at: url).name) ?? url.lastPathComponent
        let encrypted = (try? backupIsEncrypted(at: url)) ?? false
        return DirectoryInspection(kind: .itunesBackup, title: title, encrypted: encrypted)
    }
    guard let items = try? ContentLibrary.scan(root: url), !items.isEmpty else {
        return nil
    }
    return DirectoryInspection(kind: .content, title: url.lastPathComponent, encrypted: false)
}

public func discoverDevices(volumeRoots: [URL], backupRoot: URL?) -> [DiscoveredDirectory] {
    var found = [DiscoveredDirectory]()
    var seen = Set<String>()
    func consider(_ url: URL) {
        let path = url.standardizedFileURL.path
        guard seen.insert(path).inserted, let inspection = inspectDirectory(url) else { return }
        found.append(DiscoveredDirectory(path: path, inspection: inspection))
    }
    if let backupRoot, FileManager.default.fileExists(atPath: backupRoot.path) {
        let children = (try? FileManager.default.contentsOfDirectory(
            at: backupRoot,
            includingPropertiesForKeys: [.isDirectoryKey]
        )) ?? []
        for child in children {
            consider(child)
        }
    }
    for volume in volumeRoots {
        consider(volume)
        let children = (try? FileManager.default.contentsOfDirectory(
            at: volume,
            includingPropertiesForKeys: nil
        )) ?? []
        for child in children {
            var isDirectory: ObjCBool = false
            if FileManager.default.fileExists(atPath: child.path, isDirectory: &isDirectory), isDirectory.boolValue {
                consider(child)
            }
        }
    }
    return found.sorted { $0.path < $1.path }
}
