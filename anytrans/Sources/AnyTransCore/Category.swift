import Foundation

public enum MediaCategory: String, Codable, CaseIterable, Equatable, Sendable, Identifiable {
    case photos
    case videos
    case music
    case contacts
    case messages
    case books
    case files
    case ringtones
    case voiceMemos

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .photos: "Photos"
        case .videos: "Videos"
        case .music: "Music"
        case .contacts: "Contacts"
        case .messages: "Messages"
        case .books: "Books"
        case .files: "Files"
        case .ringtones: "Ringtones"
        case .voiceMemos: "Voice Memos"
        }
    }

    public var folderName: String {
        switch self {
        case .photos: "Photos"
        case .videos: "Videos"
        case .music: "Music"
        case .contacts: "Contacts"
        case .messages: "Messages"
        case .books: "Books"
        case .files: "Files"
        case .ringtones: "Ringtones"
        case .voiceMemos: "VoiceMemos"
        }
    }
}

private let photoExtensions: Set<String> = [
    "jpg", "jpeg", "png", "heic", "heif", "gif", "tif", "tiff", "jxl", "webp", "dng", "raw",
]
private let videoExtensions: Set<String> = ["mov", "mp4", "m4v", "avi", "mkv"]
private let audioExtensions: Set<String> = ["mp3", "m4a", "aac", "wav", "flac", "aiff", "aif"]
private let bookExtensions: Set<String> = ["epub", "pdf", "ibooks"]

public func fileExtension(_ name: String) -> String {
    let ext = URL(fileURLWithPath: name).pathExtension.lowercased()
    return ext
}

public func classify(relativePath: String) -> MediaCategory {
    let parts = relativePath.split(separator: "/").map { $0.lowercased() }
    let name = parts.last ?? ""
    let ext = fileExtension(name)
    if parts.contains("dcim") {
        if videoExtensions.contains(ext) { return .videos }
        if photoExtensions.contains(ext) { return .photos }
    }
    if parts.contains("ringtones") || ext == "m4r" { return .ringtones }
    if parts.contains("voicememos") { return .voiceMemos }
    if parts.contains("contacts") || ext == "vcf" { return .contacts }
    if parts.contains("messages") || name == "sms.db" { return .messages }
    if parts.contains("books") || bookExtensions.contains(ext) { return .books }
    if photoExtensions.contains(ext) { return .photos }
    if videoExtensions.contains(ext) { return .videos }
    if audioExtensions.contains(ext) { return .music }
    return .files
}

public func classifyBackupFile(domain: String, relativePath: String) -> MediaCategory? {
    let path = relativePath.replacingOccurrences(of: "\\", with: "/")
    let lower = path.lowercased()
    if lower.isEmpty { return nil }
    if lower.contains("/caches/") || lower.contains("thumbnail") || lower.hasSuffix(".ithmb") {
        return nil
    }
    if domain == "CameraRollDomain" {
        let category = classify(relativePath: path)
        return (category == .photos || category == .videos) ? category : nil
    }
    if domain == "MediaDomain" {
        if lower.contains("ringtone") { return .ringtones }
        if lower.contains("voicememo") || lower.contains("/recordings/") { return .voiceMemos }
        if lower.contains("itunes_control/music") || lower.contains("purchases") {
            let category = classify(relativePath: path)
            if category == .music || category == .videos || category == .voiceMemos {
                return category
            }
        }
        return nil
    }
    if domain == "HomeDomain" {
        if lower.hasSuffix("/sms.db") || lower == "library/sms/sms.db" { return .messages }
        if lower.contains("library/addressbook/") { return .contacts }
        if lower.contains("/books/") {
            let category = classify(relativePath: path)
            return category == .books ? category : nil
        }
        return nil
    }
    if domain.hasPrefix("AppDomain") {
        let category = classify(relativePath: path)
        return category == .files ? nil : category
    }
    return nil
}

public func isConvertiblePhotoExtension(_ ext: String) -> Bool {
    ["heic", "heif", "jxl"].contains(ext.lowercased())
}
