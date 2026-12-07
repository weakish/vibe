@testable import AnyTransCore
import XCTest

final class CoreTests: XCTestCase {
    private var directories: [URL] = []

    override func tearDown() {
        for url in directories {
            try? FileManager.default.removeItem(at: url)
        }
        directories = []
        super.tearDown()
    }

    func testSHA256KnownAnswers() throws {
        XCTAssertEqual(
            SHA256.hex(of: Data("abc".utf8)),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        )
        XCTAssertEqual(
            SHA256.hex(of: Data()),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        )
        let url = try temp().appendingPathComponent("abc.txt")
        try Data("abc".utf8).write(to: url)
        XCTAssertEqual(try SHA256.hex(ofFile: url), SHA256.hex(of: Data("abc".utf8)))
    }

    func testClassifyLibraryAndBackupPaths() {
        XCTAssertEqual(classify(relativePath: "DCIM/100APPLE/IMG_0001.JPG"), .photos)
        XCTAssertEqual(classify(relativePath: "DCIM/100APPLE/IMG_0001.MOV"), .videos)
        XCTAssertEqual(classify(relativePath: "Ringtones/alarm.m4a"), .ringtones)
        XCTAssertEqual(classify(relativePath: "VoiceMemos/note.m4a"), .voiceMemos)
        XCTAssertEqual(classify(relativePath: "Contacts/people.vcf"), .contacts)
        XCTAssertEqual(classify(relativePath: "Messages/sms.db"), .messages)
        XCTAssertEqual(classify(relativePath: "Books/novel.epub"), .books)
        XCTAssertEqual(classify(relativePath: "Files/notes.txt"), .files)
        XCTAssertNil(classifyBackupFile(domain: "CameraRollDomain", relativePath: "Media/Caches/thumb.JPG"))
        XCTAssertEqual(
            classifyBackupFile(domain: "HomeDomain", relativePath: "Library/SMS/sms.db"),
            .messages
        )
        XCTAssertEqual(
            classifyBackupFile(domain: "MediaDomain", relativePath: "Media/iTunes_Control/Music/song.mp3"),
            .music
        )
    }

    func testScanSkipsHiddenFilesAndSymlinks() throws {
        let root = try temp()
        let outside = try temp()
        try Data("photo".utf8).write(to: root.appendingPathComponent("vacation.jpg"))
        try Data("hidden".utf8).write(to: root.appendingPathComponent(".secret.jpg"))
        try Data("outside".utf8).write(to: outside.appendingPathComponent("outside.jpg"))
        try FileManager.default.createSymbolicLink(
            at: root.appendingPathComponent("linked.jpg"),
            withDestinationURL: outside.appendingPathComponent("outside.jpg")
        )
        let names = try ContentLibrary.scan(root: root).map(\.name)
        XCTAssertEqual(names, ["vacation.jpg"])
        XCTAssertThrowsError(try ContentLibrary.scan(root: root.appendingPathComponent("missing")))
        XCTAssertThrowsError(try ContentLibrary.scan(root: root.appendingPathComponent("vacation.jpg")))
    }

    func testTransferSkipsRenamesAndRejectsEscape() throws {
        let source = try temp()
        let destination = try temp()
        try Data("photo".utf8).write(to: source.appendingPathComponent("vacation.jpg"))
        let first = try Transfer.copy(
            from: source, to: destination, relativePaths: ["vacation.jpg"], clash: .rename
        )
        XCTAssertEqual(first.copied, 1)
        XCTAssertEqual(try Data(contentsOf: destination.appendingPathComponent("Photos/vacation.jpg")), Data("photo".utf8))
        let second = try Transfer.copy(
            from: source, to: destination, relativePaths: ["vacation.jpg"], clash: .rename
        )
        XCTAssertEqual(second.skipped, 1)
        try Data("other".utf8).write(to: source.appendingPathComponent("vacation.jpg"))
        let renamed = try Transfer.copy(
            from: source, to: destination, relativePaths: ["vacation.jpg"], clash: .rename
        )
        XCTAssertEqual(renamed.copied, 1)
        XCTAssertTrue(FileManager.default.fileExists(atPath: destination.appendingPathComponent("Photos/vacation 2.jpg").path))
        let repeated = try Transfer.copy(
            from: source, to: destination, relativePaths: ["vacation.jpg"], clash: .rename
        )
        XCTAssertEqual(repeated.skipped, 1)
        let escaped = try Transfer.copy(
            from: source, to: destination, relativePaths: ["../outside.txt"], clash: .rename
        )
        XCTAssertEqual(escaped.copied, 0)
        XCTAssertEqual(escaped.failures.count, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: destination.deletingLastPathComponent().appendingPathComponent("outside.txt").path))
    }

    func testCopyKeepsDestinationWithinTheChosenFolder() throws {
        let source = try temp()
        let destination = try temp()
        let outside = try temp()
        try Data("photo".utf8).write(to: source.appendingPathComponent("vacation.jpg"))
        let photos = destination.appendingPathComponent("Photos")
        try FileManager.default.createSymbolicLink(at: photos, withDestinationURL: outside)
        let report = try Transfer.copy(from: source, to: destination, relativePaths: ["vacation.jpg"])
        XCTAssertEqual(report.failures.count, 1)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: outside.path), [])
    }

    func testDeleteStaysInsideTheLibrary() throws {
        let root = try temp()
        let file = root.appendingPathComponent("Files/note.txt")
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("note".utf8).write(to: file)
        XCTAssertEqual(try deleteItems(root: root, relativePaths: ["Files/note.txt"]), 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
        XCTAssertThrowsError(try deleteItems(root: root, relativePaths: ["../outside.txt"]))
    }

    func testIncrementalBackupRestoreAndGarbageCollection() throws {
        let library = try temp()
        let storeRoot = try temp()
        try Data("one".utf8).write(to: library.appendingPathComponent("song.mp3"))
        let store = try BackupStore(root: storeRoot)
        let start = Date(timeIntervalSinceReferenceDate: 800_000_000.1)
        let first = try store.createBackup(library: library, label: "Phone", now: start)
        XCTAssertEqual(first.changedCount, 1)
        XCTAssertEqual(first.unchangedCount, 0)
        let legacyEncoder = JSONEncoder()
        legacyEncoder.dateEncodingStrategy = .iso8601
        try legacyEncoder.encode(first).write(to: storeRoot.appendingPathComponent("manifests/\(first.id).json"))
        let second = try store.createBackup(library: library, label: "Phone", now: start.addingTimeInterval(0.1))
        XCTAssertEqual(second.unchangedCount, 1)
        XCTAssertEqual(second.parentID, first.id)
        XCTAssertEqual(try blobCount(storeRoot), 1)
        try Data("two".utf8).write(to: library.appendingPathComponent("song.mp3"))
        let third = try store.createBackup(library: library, label: "Phone", now: start.addingTimeInterval(0.2))
        XCTAssertEqual(third.changedCount, 1)
        XCTAssertEqual(third.parentID, second.id)
        let backups = try store.listBackups()
        XCTAssertEqual(backups.map(\.id), [third.id, second.id, first.id])
        XCTAssertEqual(backups.first?.created, third.created)
        XCTAssertEqual(try blobCount(storeRoot), 2)
        let restored = try temp()
        let restoredFile = restored.appendingPathComponent("song.mp3")
        try FileManager.default.createDirectory(at: restoredFile, withIntermediateDirectories: false)
        let sentinel = restoredFile.appendingPathComponent("keep.txt")
        try Data("keep".utf8).write(to: sentinel)
        XCTAssertThrowsError(try store.restore(third.id, to: restored))
        XCTAssertEqual(try Data(contentsOf: sentinel), Data("keep".utf8))
        try FileManager.default.removeItem(at: restoredFile)
        try Data("old".utf8).write(to: restoredFile)
        let report = try store.restore(third.id, to: restored)
        XCTAssertEqual(report.copied, 1)
        XCTAssertEqual(try Data(contentsOf: restored.appendingPathComponent("song.mp3")), Data("two".utf8))
        try store.deleteBackup(id: first.id)
        try store.deleteBackup(id: second.id)
        XCTAssertEqual(try blobCount(storeRoot), 1)
        try store.deleteBackup(id: third.id)
        XCTAssertEqual(try blobCount(storeRoot), 0)
        XCTAssertThrowsError(try BackupStore(root: library).createBackup(library: library, label: "same"))
    }

    func testSchedulesAndDueRunner() throws {
        let calendar = utcCalendar()
        let now = try date(DateComponents(year: 2026, month: 6, day: 10, hour: 10, minute: 30), calendar)
        var hourly = BackupSchedule(libraryPath: "/library", interval: .hourly, minute: 15, hour: 0)
        let slot = try mostRecentSlot(hourly, now: now, calendar: calendar)
        XCTAssertEqual(slot, try date(DateComponents(year: 2026, month: 6, day: 10, hour: 10, minute: 15), calendar))
        XCTAssertTrue(try isDue(hourly, now: now, calendar: calendar))
        hourly.lastRun = try date(DateComponents(year: 2026, month: 6, day: 10, hour: 10, minute: 20), calendar)
        XCTAssertFalse(try isDue(hourly, now: now, calendar: calendar))
        hourly.enabled = false
        hourly.lastRun = nil
        XCTAssertFalse(try isDue(hourly, now: now, calendar: calendar))

        let weekday = calendar.component(.weekday, from: now)
        let weekly = BackupSchedule(
            libraryPath: "/library", interval: .weekly, minute: 0, hour: 15, weekday: weekday
        )
        let weeklySlot = try mostRecentSlot(weekly, now: now, calendar: calendar)
        XCTAssertLessThan(weeklySlot, now)
        XCTAssertEqual(calendar.component(.weekday, from: weeklySlot), weekday)

        let library = try temp()
        try Data("song".utf8).write(to: library.appendingPathComponent("song.mp3"))
        let backupRoot = try temp()
        var state = AppState.fresh(backupRoot: backupRoot.path)
        state.schedules = [
            BackupSchedule(libraryPath: library.path, interval: .daily, minute: 0, hour: 0),
            BackupSchedule(libraryPath: backupRoot.appendingPathComponent("missing").path, interval: .daily),
        ]
        let report = try runDueBackups(state: &state, now: now, calendar: calendar)
        XCTAssertEqual(report.manifests.count, 1)
        XCTAssertEqual(report.failures.count, 1)
        XCTAssertNotNil(state.schedules[0].lastRun)
        XCTAssertNil(state.schedules[1].lastRun)
        let again = try runDueBackups(state: &state, now: now, calendar: calendar)
        XCTAssertTrue(again.manifests.isEmpty)
        XCTAssertThrowsError(try validate(BackupSchedule(libraryPath: "/library", interval: .daily, minute: 60)))
    }

    func testPropertyLists() throws {
        let xml = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0">
        <dict>
        \t<key>Device Name</key>
        \t<string>A &amp; B</string>
        \t<key>IsEncrypted</key>
        \t<false/>
        \t<key>Applications</key>
        \t<dict>
        \t\t<key>com.example.photos</key>
        \t\t<dict><key>CFBundleDisplayName</key><string>Photos</string></dict>
        \t</dict>
        </dict>
        </plist>
        """
        let parsed = try loadPlist(from: Data(xml.utf8))
        XCTAssertEqual(parsed["Device Name"]?.string, "A & B")
        XCTAssertEqual(parsed["IsEncrypted"]?.bool, false)
        XCTAssertEqual(installedApps(in: parsed).first?.displayName, "Photos")

        let binary = Data(hex: binaryPlistFixture)
        let fromBinary = try loadPlist(from: binary)
        XCTAssertEqual(fromBinary["Device Name"]?.string, "Ada Phone")
        XCTAssertEqual(fromBinary["Product Version"]?.string, "18.0")
        XCTAssertEqual(fromBinary["IsEncrypted"]?.bool, false)
        XCTAssertEqual(installedApps(in: fromBinary).first?.displayName, "Photos")
        XCTAssertEqual(try loadPlist(from: Data("<plist><array><dict/></array></plist>".utf8)), .array([.dictionary([:])]))
        XCTAssertThrowsError(try loadPlist(from: Data(binary.dropLast())))
        XCTAssertThrowsError(try loadPlist(from: Data("<plist><false/>".utf8)))
    }

    func testFinderBackupExtractsUserContent() throws {
        let backup = try makeBackup(encrypted: false)
        let catalog = try ITunesBackup.open(at: backup)
        XCTAssertEqual(catalog.info.name, "Ada Phone")
        XCTAssertEqual(catalog.entries.map(\.name).sorted(), ["AddressBook.sqlitedb", "IMG.JPG", "sms.db"])
        XCTAssertEqual(catalog.apps.first?.displayName, "Photos")
        let destination = try temp()
        let report = try ITunesBackup.extract(
            at: backup,
            to: destination,
            categories: Set(MediaCategory.allCases)
        )
        XCTAssertEqual(report.copied, 3)
        XCTAssertEqual(report.messagesExported, 2)
        XCTAssertEqual(report.contactsExported, 1)
        XCTAssertEqual(report.appsListed, 1)
        let csv = try String(contentsOf: destination.appendingPathComponent("Messages/messages.csv"), encoding: .utf8)
        XCTAssertTrue(csv.contains("2001-01-01T00:01:40Z"))
        XCTAssertTrue(csv.contains("hello"))
        let cards = parseVCards(
            try String(contentsOf: destination.appendingPathComponent("Contacts/addressbook.vcf"), encoding: .utf8)
        )
        XCTAssertEqual(cards.first?.fullName, "Ada Lovelace")
        XCTAssertEqual(cards.first?.phones, ["+15550001"])
        XCTAssertEqual(cards.first?.emails, ["ada@example.com"])
        let linkedDestination = try temp()
        let outside = try temp()
        try FileManager.default.createSymbolicLink(
            at: linkedDestination.appendingPathComponent("Photos"),
            withDestinationURL: outside
        )
        XCTAssertThrowsError(try ITunesBackup.extract(at: backup, to: linkedDestination, categories: [.photos]))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: outside.path), [])
        let encrypted = try makeBackup(encrypted: true)
        XCTAssertTrue(try backupIsEncrypted(at: encrypted))
        XCTAssertThrowsError(try ITunesBackup.open(at: encrypted))
    }

    func testMessagesContactsCommandsAndDiscovery() throws {
        XCTAssertEqual(dateFromAppleTimestamp(0).timeIntervalSinceReferenceDate, 0, accuracy: 0.001)
        XCTAssertEqual(dateFromAppleTimestamp(90).timeIntervalSinceReferenceDate, 90, accuracy: 0.001)
        XCTAssertEqual(
            dateFromAppleTimestamp(150_000_000_000).timeIntervalSinceReferenceDate,
            150_000_000,
            accuracy: 0.001
        )
        XCTAssertEqual(
            dateFromAppleTimestamp(730_000_000_000_000_000).timeIntervalSinceReferenceDate,
            730_000_000,
            accuracy: 0.001
        )
        let cards = parseVCards("BEGIN:VCARD\r\nN:Hopper;Grace;;;\r\nFN:Ada \r\n Lovelace\r\nTEL;TYPE=CELL:+1\r\nEND:VCARD\r\n")
        XCTAssertEqual(cards.first?.fullName, "Ada Lovelace")
        XCTAssertEqual(cards.first?.phones, ["+1"])
        XCTAssertTrue(vCard(from: ContactCard(fullName: "A, B")).contains("FN:A\\, B"))

        let command = try ffmpegRingtoneCommand(
            ffmpeg: "ffmpeg", input: "in.m4a", output: "out.m4r", start: 1.5, duration: 20
        )
        XCTAssertEqual(command.arguments, ["-y", "-ss", "1.500", "-t", "20.000", "-i", "in.m4a", "-vn", "-c:a", "aac", "-b:a", "128k", "out.m4r"])
        XCTAssertThrowsError(try validateRingtone(start: 0, duration: 31))
        XCTAssertThrowsError(try validateRingtone(start: .infinity, duration: 30))
        XCTAssertThrowsError(try validateRingtone(start: 0, duration: .nan))
        let echoed = try runCommand(ExternalCommand(executable: "/bin/echo", arguments: ["ok"]))
        XCTAssertTrue(echoed.contains("ok"))
        XCTAssertNotNil(ToolLookup.find("true"))

        let library = try temp()
        try Data("heic".utf8).write(to: library.appendingPathComponent("shot.heic"))
        let items = try ContentLibrary.scan(root: library)
        let report = convertImages(in: library, items: items, format: .jpeg, transcoder: CopyTranscoder())
        XCTAssertEqual(report.converted, 1)
        XCTAssertEqual(try Data(contentsOf: library.appendingPathComponent("shot.jpg")), Data("jpeg".utf8))
        XCTAssertEqual(
            imageConvertCommand(tool: .sips, input: "a.heic", output: "a.jpg", format: .jpeg).arguments,
            ["-s", "format", "jpeg", "a.heic", "--out", "a.jpg"]
        )

        let backups = try temp()
        let found = discoverDevices(volumeRoots: [library], backupRoot: backups)
        XCTAssertEqual(found.map(\.inspection.kind), [.content])
        XCTAssertEqual(formatByteCount(1536), "1.5 KB")
        XCTAssertEqual(formatByteCount(500), "500 B")

        var state = AppState.fresh(backupRoot: backups.path)
        try StateStore.insertLibrary(
            LibraryRecord(name: "Phone", path: library.path, kind: .content), into: &state
        )
        XCTAssertThrowsError(
            try StateStore.insertLibrary(
                LibraryRecord(name: "Again", path: library.path, kind: .content), into: &state
            )
        )
        let stateURL = try temp().appendingPathComponent("state.json")
        try StateStore.save(state, to: stateURL)
        let loaded = try StateStore.load(from: stateURL)
        XCTAssertEqual(loaded.libraries.map(\.name), ["Phone"])
        let mode = try FileManager.default.attributesOfItem(atPath: stateURL.path)[.posixPermissions] as? NSNumber
        XCTAssertEqual(mode?.uint16Value, 0o600)
    }

    private func temp() throws -> URL {
        let url = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("anytrans-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        directories.append(url)
        return url
    }

    private func utcCalendar() -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar
    }

    private func date(_ components: DateComponents, _ calendar: Calendar) throws -> Date {
        var parts = components
        parts.calendar = calendar
        parts.timeZone = calendar.timeZone
        return try XCTUnwrap(calendar.date(from: parts))
    }

    private func blobCount(_ root: URL) throws -> Int {
        guard let enumerator = FileManager.default.enumerator(
            at: root.appendingPathComponent("blobs"),
            includingPropertiesForKeys: [.isRegularFileKey]
        ) else {
            return 0
        }
        var count = 0
        for case let url as URL in enumerator {
            let values = try url.resourceValues(forKeys: [.isRegularFileKey])
            if values.isRegularFile == true {
                count += 1
            }
        }
        return count
    }

    private func makeBackup(encrypted: Bool) throws -> URL {
        let root = try temp()
        let info = """
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0"><dict>
        <key>Device Name</key><string>Ada Phone</string>
        <key>Product Version</key><string>18.0</string>
        <key>Applications</key><dict>
        <key>com.example.photos</key><dict><key>CFBundleDisplayName</key><string>Photos</string></dict>
        </dict>
        </dict></plist>
        """
        try Data(info.utf8).write(to: root.appendingPathComponent("Info.plist"))
        let manifest = """
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0"><dict><key>IsEncrypted</key><\(encrypted ? "true" : "false")/></dict></plist>
        """
        try Data(manifest.utf8).write(to: root.appendingPathComponent("Manifest.plist"))
        let database = root.appendingPathComponent("Manifest.db")
        let photoID = "ab" + String(repeating: "c", count: 38)
        let smsID = "cd" + String(repeating: "1", count: 38)
        let contactID = "ef" + String(repeating: "2", count: 38)
        let cacheID = "ad" + String(repeating: "0", count: 38)
        try SQLite.execute(path: database.path, sql: """
        CREATE TABLE Files (fileID TEXT PRIMARY KEY, domain TEXT, relativePath TEXT, flags INTEGER, file BLOB);
        INSERT INTO Files VALUES ('\(photoID)', 'CameraRollDomain', 'Media/DCIM/100APPLE/IMG.JPG', 1, NULL);
        INSERT INTO Files VALUES ('\(smsID)', 'HomeDomain', 'Library/SMS/sms.db', 1, NULL);
        INSERT INTO Files VALUES ('\(contactID)', 'HomeDomain', 'Library/AddressBook/AddressBook.sqlitedb', 1, NULL);
        INSERT INTO Files VALUES ('\(cacheID)', 'CameraRollDomain', 'Media/Caches/thumb.JPG', 1, NULL);
        INSERT INTO Files VALUES ('1111111111111111111111111111111111111111', 'CameraRollDomain', 'Media/DCIM', 2, NULL);
        """)
        try writeBlob(root, photoID, Data("jpeg".utf8))
        try writeBlob(root, cacheID, Data("thumb".utf8))
        let sms = try temp().appendingPathComponent("sms.db")
        try SQLite.execute(path: sms.path, sql: """
        CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, date INTEGER, is_from_me INTEGER, handle_id INTEGER);
        CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
        INSERT INTO handle VALUES (1, '+15551212');
        INSERT INTO message VALUES (1, 'hello', 100, 0, 1);
        INSERT INTO message VALUES (2, 'later', 730000000000000000, 1, 1);
        """)
        try writeBlob(root, smsID, try Data(contentsOf: sms))
        let people = try temp().appendingPathComponent("AddressBook.sqlitedb")
        try SQLite.execute(path: people.path, sql: """
        CREATE TABLE ABPerson (ROWID INTEGER PRIMARY KEY, First TEXT, Last TEXT, Organization TEXT);
        CREATE TABLE ABMultiValue (record_id INTEGER, property INTEGER, value TEXT);
        INSERT INTO ABPerson VALUES (4, 'Ada', 'Lovelace', '');
        INSERT INTO ABMultiValue VALUES (4, 3, '+15550001');
        INSERT INTO ABMultiValue VALUES (4, 4, 'ada@example.com');
        """)
        try writeBlob(root, contactID, try Data(contentsOf: people))
        return root
    }

    private func writeBlob(_ root: URL, _ fileID: String, _ data: Data) throws {
        let folder = root.appendingPathComponent(String(fileID.prefix(2)), isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try data.write(to: folder.appendingPathComponent(fileID))
    }
}

private struct CopyTranscoder: ImageTranscoder {
    func convert(input: URL, output: URL, format: ImageFormat) throws {
        try Data("jpeg".utf8).write(to: output)
    }
}

private let binaryPlistFixture = """
62706c6973743030d50102030405060b0c0d0e5c4170706c69636174696f6e735d4275696c642056657273696f6e5b446576696365204e616d655b4973456e637279707465645f100f50726f647563742056657273696f6ed107085f1012636f6d2e6578616d706c652e70686f746f73d1090a5f1013434642756e646c65446973706c61794e616d655650686f746f735732324133333534594164612050686f6e65085431382e300813202e3a46585b7073899098a2a30000000000000101000000000000000f000000000000000000000000000000a8
"""

private extension Data {
    init(hex: String) {
        var data = Data()
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            data.append(UInt8(hex[index..<next], radix: 16)!)
            index = next
        }
        self = data
    }
}
