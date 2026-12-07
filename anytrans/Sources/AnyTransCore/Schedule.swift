import Foundation

public enum BackupInterval: String, Codable, CaseIterable, Sendable {
    case hourly
    case daily
    case weekly
}

public struct BackupSchedule: Codable, Equatable, Sendable, Identifiable {
    public var id: UUID
    public var libraryPath: String
    public var interval: BackupInterval
    public var minute: Int
    public var hour: Int
    public var weekday: Int
    public var lastRun: Date?
    public var enabled: Bool

    public init(
        id: UUID = UUID(),
        libraryPath: String,
        interval: BackupInterval,
        minute: Int = 0,
        hour: Int = 2,
        weekday: Int = 1,
        lastRun: Date? = nil,
        enabled: Bool = true
    ) {
        self.id = id
        self.libraryPath = libraryPath
        self.interval = interval
        self.minute = minute
        self.hour = hour
        self.weekday = weekday
        self.lastRun = lastRun
        self.enabled = enabled
    }

    public static let weekdayLabels = [
        "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
    ]

    public var weekdayLabel: String {
        guard (1...7).contains(weekday) else { return "Sunday" }
        return Self.weekdayLabels[weekday - 1]
    }
}

public struct ScheduledBackupReport: Equatable, Sendable {
    public var manifests: [BackupManifest]
    public var failures: [String]

    public init(manifests: [BackupManifest] = [], failures: [String] = []) {
        self.manifests = manifests
        self.failures = failures
    }
}

public func validate(_ schedule: BackupSchedule) throws {
    if schedule.libraryPath.isEmpty {
        throw AnyTransError(message: "a schedule needs a library")
    }
    if !(0...59).contains(schedule.minute) {
        throw AnyTransError(message: "minute must be from 0 to 59")
    }
    if !(0...23).contains(schedule.hour) {
        throw AnyTransError(message: "hour must be from 0 to 23")
    }
    if schedule.interval == .weekly && !(1...7).contains(schedule.weekday) {
        throw AnyTransError(message: "weekday must be from Sunday to Saturday")
    }
}

public func mostRecentSlot(_ schedule: BackupSchedule, now: Date, calendar: Calendar) throws -> Date {
    try validate(schedule)
    switch schedule.interval {
    case .hourly:
        var parts = calendar.dateComponents([.year, .month, .day, .hour], from: now)
        parts.minute = schedule.minute
        parts.second = 0
        let thisHour = try date(parts, calendar: calendar)
        if thisHour <= now { return thisHour }
        guard let previous = calendar.date(byAdding: .hour, value: -1, to: thisHour) else {
            throw AnyTransError(message: "cannot compute the next backup time")
        }
        return previous
    case .daily:
        var parts = calendar.dateComponents([.year, .month, .day], from: now)
        parts.hour = schedule.hour
        parts.minute = schedule.minute
        parts.second = 0
        let today = try date(parts, calendar: calendar)
        if today <= now { return today }
        guard let yesterday = calendar.date(byAdding: .day, value: -1, to: today) else {
            throw AnyTransError(message: "cannot compute the next backup time")
        }
        return yesterday
    case .weekly:
        var parts = calendar.dateComponents([.year, .month, .day], from: now)
        parts.hour = schedule.hour
        parts.minute = schedule.minute
        parts.second = 0
        let today = try date(parts, calendar: calendar)
        for delta in 0...7 {
            guard let day = calendar.date(byAdding: .day, value: -delta, to: today) else { continue }
            if calendar.component(.weekday, from: day) == schedule.weekday && day <= now {
                return day
            }
        }
        throw AnyTransError(message: "cannot compute the next backup time")
    }
}

public func isDue(_ schedule: BackupSchedule, now: Date, calendar: Calendar) throws -> Bool {
    if !schedule.enabled { return false }
    let slot = try mostRecentSlot(schedule, now: now, calendar: calendar)
    guard let lastRun = schedule.lastRun else { return true }
    return lastRun < slot
}

public func runDueBackups(
    state: inout AppState,
    now: Date,
    calendar: Calendar
) throws -> ScheduledBackupReport {
    let store = try BackupStore(root: URL(fileURLWithPath: state.backupRoot))
    var report = ScheduledBackupReport()
    for index in state.schedules.indices {
        let schedule = state.schedules[index]
        guard try isDue(schedule, now: now, calendar: calendar) else { continue }
        let library = URL(fileURLWithPath: schedule.libraryPath)
        guard FileManager.default.fileExists(atPath: library.path) else {
            report.failures.append("\(schedule.libraryPath): library is missing")
            continue
        }
        do {
            let label = library.lastPathComponent
            let manifest = try store.createBackup(library: library, label: label, now: now)
            report.manifests.append(manifest)
            state.schedules[index].lastRun = now
        } catch {
            report.failures.append("\(schedule.libraryPath): \(error)")
        }
    }
    return report
}

private func date(_ parts: DateComponents, calendar: Calendar) throws -> Date {
    guard let value = calendar.date(from: parts) else {
        throw AnyTransError(message: "cannot compute the next backup time")
    }
    return value
}
