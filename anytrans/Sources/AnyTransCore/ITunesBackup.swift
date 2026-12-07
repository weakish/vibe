import Foundation

public struct InstalledApp: Codable, Equatable, Sendable, Identifiable {
    public var bundleID: String
    public var displayName: String

    public var id: String { bundleID }

    public init(bundleID: String, displayName: String) {
        self.bundleID = bundleID
        self.displayName = displayName
    }
}

public struct BackupDeviceInfo: Equatable, Sendable {
    public var name: String
    public var productVersion: String
    public var encrypted: Bool

    public init(name: String, productVersion: String, encrypted: Bool) {
        self.name = name
        self.productVersion = productVersion
        self.encrypted = encrypted
    }
}

public struct BackupEntry: Equatable, Sendable, Identifiable {
    public var fileID: String
    public var domain: String
    public var relativePath: String
    public var category: MediaCategory
    public var byteCount: Int64

    public var id: String { fileID }

    public var name: String {
        URL(fileURLWithPath: relativePath).lastPathComponent
    }

    public init(
        fileID: String,
        domain: String,
        relativePath: String,
        category: MediaCategory,
        byteCount: Int64
    ) {
        self.fileID = fileID
        self.domain = domain
        self.relativePath = relativePath
        self.category = category
        self.byteCount = byteCount
    }
}

public struct ITunesBackupCatalog: Equatable, Sendable {
    public var info: BackupDeviceInfo
    public var apps: [InstalledApp]
    public var entries: [BackupEntry]

    public init(info: BackupDeviceInfo, apps: [InstalledApp], entries: [BackupEntry]) {
        self.info = info
        self.apps = apps
        self.entries = entries
    }
}

public struct ExtractReport: Equatable, Sendable {
    public var copied: Int
    public var messagesExported: Int
    public var contactsExported: Int
    public var appsListed: Int
    public var notes: [String]

    public init(
        copied: Int = 0,
        messagesExported: Int = 0,
        contactsExported: Int = 0,
        appsListed: Int = 0,
        notes: [String] = []
    ) {
        self.copied = copied
        self.messagesExported = messagesExported
        self.contactsExported = contactsExported
        self.appsListed = appsListed
        self.notes = notes
    }
}

public func deviceInfo(at root: URL) throws -> BackupDeviceInfo {
    let info = try loadOptionalPlist(root.appendingPathComponent("Info.plist"))
    let manifest = try loadOptionalPlist(root.appendingPathComponent("Manifest.plist"))
    let name = info?["Device Name"]?.string ?? root.lastPathComponent
    let version = info?["Product Version"]?.string ?? ""
    let encrypted = (info?["IsEncrypted"]?.bool ?? false) || (manifest?["IsEncrypted"]?.bool ?? false)
    return BackupDeviceInfo(name: name, productVersion: version, encrypted: encrypted)
}

public func backupIsEncrypted(at root: URL) throws -> Bool {
    try deviceInfo(at: root).encrypted
}

public func installedApps(in plist: PlistValue) -> [InstalledApp] {
    guard let apps = plist["Applications"]?.dictionary else { return [] }
    return apps.keys.sorted().map { bundleID in
        var name = bundleID
        if let info = apps[bundleID]?.dictionary {
            if let display = info["CFBundleDisplayName"]?.string ?? info["CFBundleName"]?.string {
                name = display
            }
        }
        return InstalledApp(bundleID: bundleID, displayName: name)
    }
}

public enum ITunesBackup {
    public static func open(at root: URL) throws -> ITunesBackupCatalog {
        let info = try deviceInfo(at: root)
        if info.encrypted {
            throw AnyTransError(message: "this Finder backup is encrypted")
        }
        let infoPlist = try loadOptionalPlist(root.appendingPathComponent("Info.plist"))
        let apps = infoPlist.map(installedApps(in:)) ?? []
        let rows = try SQLite.listFiles(path: root.appendingPathComponent("Manifest.db").path)
        var entries = [BackupEntry]()
        for row in rows {
            guard row.flags == 1,
                isFileID(row.fileID),
                let category = classifyBackupFile(domain: row.domain, relativePath: row.relativePath)
            else { continue }
            let blob = try blobURL(root: root, fileID: row.fileID)
            guard FileManager.default.fileExists(atPath: blob.path) else { continue }
            let size = (try? FileManager.default.attributesOfItem(atPath: blob.path)[.size] as? NSNumber)?
                .int64Value ?? 0
            entries.append(
                BackupEntry(
                    fileID: row.fileID,
                    domain: row.domain,
                    relativePath: row.relativePath,
                    category: category,
                    byteCount: size
                )
            )
        }
        return ITunesBackupCatalog(
            info: info,
            apps: apps,
            entries: entries.sorted { $0.relativePath < $1.relativePath }
        )
    }

    public static func extract(
        at root: URL,
        to destination: URL,
        categories: Set<MediaCategory>,
        fileIDs: Set<String>? = nil
    ) throws -> ExtractReport {
        let catalog = try open(at: root)
        try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
        var report = ExtractReport()
        var messageDatabases = [URL]()
        var contactDatabases = [URL]()
        for entry in catalog.entries {
            if let fileIDs, !fileIDs.contains(entry.fileID) { continue }
            if fileIDs == nil && !categories.contains(entry.category) { continue }
            let blob = try blobURL(root: root, fileID: entry.fileID)
            let relative = destinationRelative(entry)
            let output = try PathSafety.resolve(root: destination, relativePath: relative)
            try copyRegularFile(from: blob, to: output, replacing: true)
            report.copied += 1
            if entry.category == .messages && entry.name.lowercased() == "sms.db" {
                messageDatabases.append(blob)
            }
            let contactName = entry.name.lowercased()
            if entry.category == .contacts
                && (contactName.hasSuffix(".sqlite") || contactName.contains("addressbook")) {
                contactDatabases.append(blob)
            }
        }
        if !messageDatabases.isEmpty {
            try exportMessages(messageDatabases, to: destination, report: &report)
        }
        if !contactDatabases.isEmpty {
            try exportContacts(contactDatabases, to: destination, report: &report)
        }
        if fileIDs == nil {
            let appsURL = try PathSafety.resolve(root: destination, relativePath: "Apps/applications.json")
            try FileManager.default.createDirectory(
                at: appsURL.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            try encoder.encode(catalog.apps).write(to: appsURL, options: .atomic)
            report.appsListed = catalog.apps.count
        }
        return report
    }
}

func destinationRelative(_ entry: BackupEntry) -> String {
    let domain = PathSafety.sanitizeComponent(entry.domain)
    let relative = entry.relativePath.split(separator: "/").map { PathSafety.sanitizeComponent(String($0)) }
        .joined(separator: "/")
    return "\(entry.category.folderName)/\(domain)/\(relative)"
}

func blobURL(root: URL, fileID: String) throws -> URL {
    try PathSafety.resolve(root: root, relativePath: "\(fileID.prefix(2))/\(fileID)")
}

func isFileID(_ value: String) -> Bool {
    value.count == 40 && value.allSatisfy(\.isHexDigit)
}

private func exportMessages(_ databases: [URL], to destination: URL, report: inout ExtractReport) throws {
    var messages = [TextMessage]()
    for database in databases {
        do {
            let rows = try readTextMessages(database: database).filter { !$0.body.isEmpty }
            messages.append(contentsOf: rows)
        } catch {
            report.notes.append("messages: \(error)")
        }
    }
    guard !messages.isEmpty else { return }
    let output = try PathSafety.resolve(root: destination, relativePath: "Messages/messages.csv")
    try FileManager.default.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
    let csv = messagesCSV(messages)
    try Data(csv.utf8).write(to: output, options: .atomic)
    report.messagesExported = messages.count
}

private func exportContacts(_ databases: [URL], to destination: URL, report: inout ExtractReport) throws {
    var cards = [ContactCard]()
    for database in databases {
        do {
            cards.append(contentsOf: try readAddressBook(database: database))
        } catch {
            report.notes.append("contacts: \(error)")
        }
    }
    let named = cards.filter { !$0.fullName.isEmpty || !$0.phones.isEmpty || !$0.emails.isEmpty }
    guard !named.isEmpty else { return }
    let output = try PathSafety.resolve(root: destination, relativePath: "Contacts/addressbook.vcf")
    try FileManager.default.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
    let body = named.map(vCard(from:)).joined()
    try Data(body.utf8).write(to: output, options: .atomic)
    report.contactsExported = named.count
}

private func loadOptionalPlist(_ url: URL) throws -> PlistValue? {
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    return try loadPlist(at: url)
}
