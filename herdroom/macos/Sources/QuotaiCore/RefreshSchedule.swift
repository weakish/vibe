import Foundation

public let refreshScheduleDefaultsKey = "refreshSchedule"
private let refreshOnOpenDefaultsKey = "refreshOnOpen"
private let minimumRefreshOnOpenInterval: TimeInterval = 60

public func storedRefreshOnOpen(defaults: UserDefaults) -> Bool {
    defaults.bool(forKey: refreshOnOpenDefaultsKey)
}

public func saveRefreshOnOpen(_ enabled: Bool, defaults: UserDefaults) {
    defaults.set(enabled, forKey: refreshOnOpenDefaultsKey)
}

public func shouldRefreshOnOpen(enabled: Bool, lastCheck: Date?, now: Date) -> Bool {
    guard enabled else { return false }
    guard let lastCheck else { return true }
    let elapsed = now.timeIntervalSince(lastCheck)
    return elapsed < 0 || elapsed >= minimumRefreshOnOpenInterval
}

public enum RefreshSchedule: Equatable, Sendable {
    case interval(TimeInterval)
    case off
}

public struct RefreshScheduleState: Equatable, Sendable {
    public var selection: RefreshSchedule?
    public var note: String?
    public var interval: TimeInterval?

    public init(selection: RefreshSchedule?, note: String?, interval: TimeInterval?) {
        self.selection = selection
        self.note = note
        self.interval = interval
    }
}

struct RefreshChoice: Equatable, Sendable {
    var title: String
    var schedule: RefreshSchedule
}

func refreshScheduleChoices() -> [RefreshChoice] {
    [
        RefreshChoice(title: refreshIntervalLabel(5 * 60), schedule: .interval(5 * 60)),
        RefreshChoice(title: refreshIntervalLabel(15 * 60), schedule: .interval(15 * 60)),
        RefreshChoice(title: refreshIntervalLabel(30 * 60), schedule: .interval(30 * 60)),
        RefreshChoice(title: refreshIntervalLabel(60 * 60), schedule: .interval(60 * 60)),
        RefreshChoice(title: "Off", schedule: .off),
    ]
}

public func refreshScheduleTitle(_ schedule: RefreshSchedule) -> String {
    switch schedule {
    case .off:
        return "Scheduled refresh off"
    case let .interval(seconds):
        return refreshIntervalLabel(seconds)
    }
}

public func refreshScheduleToken(_ schedule: RefreshSchedule) -> String? {
    switch schedule {
    case .interval(let seconds) where seconds == TimeInterval(5 * 60):
        return "5m"
    case .interval(let seconds) where seconds == TimeInterval(15 * 60):
        return "15m"
    case .interval(let seconds) where seconds == TimeInterval(30 * 60):
        return "30m"
    case .interval(let seconds) where seconds == TimeInterval(60 * 60):
        return "1h"
    case .off:
        return "off"
    default:
        return nil
    }
}

public func refreshSchedule(token: String) -> RefreshSchedule? {
    switch token {
    case "5m":
        return .interval(5 * 60)
    case "15m":
        return .interval(15 * 60)
    case "30m":
        return .interval(30 * 60)
    case "1h":
        return .interval(60 * 60)
    case "off":
        return .off
    default:
        return nil
    }
}

func storedRefreshSchedule(defaults: UserDefaults) -> RefreshSchedule {
    guard let token = defaults.string(forKey: refreshScheduleDefaultsKey),
          let schedule = refreshSchedule(token: token) else {
        return .interval(defaultRefreshInterval)
    }
    return schedule
}

func saveRefreshSchedule(_ schedule: RefreshSchedule, defaults: UserDefaults) {
    guard let token = refreshScheduleToken(schedule) else { return }
    defaults.set(token, forKey: refreshScheduleDefaultsKey)
}

// A non-empty QUOTAI_REFRESH_INTERVAL wins for this read and is not saved.
// Whitespace falls through to the stored choice.
public func refreshScheduleState(
    environment: [String: String],
    defaults: UserDefaults
) -> RefreshScheduleState {
    if let raw = environment["QUOTAI_REFRESH_INTERVAL"] {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            return refreshScheduleState(
                resolution: resolveRefreshInterval(
                    environment: ["QUOTAI_REFRESH_INTERVAL": trimmed]
                )
            )
        }
    }
    return refreshScheduleState(schedule: storedRefreshSchedule(defaults: defaults))
}

public func applyingRefreshSchedule(
    _ schedule: RefreshSchedule,
    defaults: UserDefaults
) -> RefreshScheduleState {
    saveRefreshSchedule(schedule, defaults: defaults)
    return refreshScheduleState(schedule: schedule)
}

public func refreshScheduleSubmenu(selection: RefreshSchedule?, refreshOnOpen: Bool = false) -> QuotaMenuEntry {
    let title = selection.map(refreshScheduleTitle) ?? "Auto refresh"
    var entries: [QuotaMenuEntry] = []
    for choice in refreshScheduleChoices() {
        if choice.schedule == .off {
            entries.append(.separator)
        }
        entries.append(.option(
            title: choice.title,
            action: .setRefreshSchedule(choice.schedule),
            checked: selection == choice.schedule
        ))
    }
    entries.append(.separator)
    entries.append(.option(title: "Refresh on Open", action: .toggleRefreshOnOpen, checked: refreshOnOpen))
    return .submenu(title: title, entries: entries)
}

private func refreshScheduleState(schedule: RefreshSchedule) -> RefreshScheduleState {
    switch schedule {
    case let .interval(seconds):
        return RefreshScheduleState(selection: schedule, note: nil, interval: seconds)
    case .off:
        return RefreshScheduleState(selection: .off, note: nil, interval: nil)
    }
}

private func refreshScheduleState(resolution: RefreshIntervalResolution) -> RefreshScheduleState {
    switch resolution {
    case let .interval(seconds):
        return RefreshScheduleState(selection: .interval(seconds), note: nil, interval: seconds)
    case .off:
        return refreshScheduleState(schedule: .off)
    case let .invalid(message):
        return RefreshScheduleState(selection: nil, note: message, interval: nil)
    }
}
