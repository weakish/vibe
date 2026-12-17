import Foundation

public struct QuotaPoolID: Hashable, Sendable {
    public static let agents = ["grok", "agy", "codex", "opencode-go"]

    public let agent: String
    public let pool: String

    var title: String {
        switch agent {
        case "grok": return "Grok"
        case "agy": return pool.isEmpty ? "Antigravity" : "Antigravity · \(pool)"
        case "codex": return pool == "codex" ? "Codex" : "Codex · \(pool)"
        case "opencode-go": return "OpenCode Go"
        default: return agent
        }
    }
}

public struct QuotaMeter: Equatable, Sendable {
    public enum ShortWindowColor: Equatable, Sendable {
        case neutral, cool, amber, warm
    }

    public static let maxBarWidth: Double = 4
    public static let minBarWidth: Double = 1

    public let id: QuotaPoolID
    public var weekly: Double?
    public var fiveHour: Double?
    public var monthly: Double?

    public var weeklyUsed: Double? {
        weekly.map { 1 - $0 }
    }

    public var barWidth: Double {
        guard let monthly else { return Self.maxBarWidth }
        let clamped = min(max(monthly, 0), 1)
        let raw = Self.minBarWidth + (Self.maxBarWidth - Self.minBarWidth) * clamped
        return (raw * 2).rounded() / 2
    }

    public var shortWindowColor: ShortWindowColor {
        guard let fiveHour else { return .neutral }
        if fiveHour < 0.2 { return .warm }
        if fiveHour <= 0.5 { return .amber }
        return .cool
    }

    public func isPeak(at date: Date = Date()) -> Bool {
        id.agent == "opencode-go" && isOpenCodeGoPeakHour(date)
    }

    public var summary: String {
        summaryText(peak: false)
    }

    public func summary(at date: Date) -> String {
        summaryText(peak: isPeak(at: date))
    }

    private func summaryText(peak: Bool) -> String {
        let weeklyText = weeklyUsed.map { "\(formatRemaining($0)) used" } ?? "unavailable"
        var parts = ["weekly \(weeklyText)"]
        if id.agent != "grok" {
            let shortText = fiveHour.map { "\(formatRemaining($0)) remaining" } ?? "unavailable"
            parts.append("5-hour \(shortText)")
        }
        if id.agent == "opencode-go" || monthly != nil {
            let monthlyText = monthly.map { "\(formatRemaining($0)) remaining" } ?? "unavailable"
            parts.append("monthly \(monthlyText)")
        }
        if peak {
            parts.append("peak hours")
        }
        return "\(id.title): \(parts.joined(separator: ", "))"
    }
}

private let openCodeGoPeakBoundaryHours = [1, 4, 6, 10]

private func utcCalendar() -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    return calendar
}

// DeepSeek models on OpenCode Go apply 2x peak pricing on weekdays
// 01:00-04:00 UTC and 06:00-10:00 UTC.
public func isOpenCodeGoPeakHour(_ date: Date = Date()) -> Bool {
    let components = utcCalendar().dateComponents([.weekday, .hour], from: date)
    guard let weekday = components.weekday, (2...6).contains(weekday),
          let hour = components.hour else {
        return false
    }
    return (1..<4).contains(hour) || (6..<10).contains(hour)
}

public func nextOpenCodeGoPeakTransition(after date: Date) -> Date {
    let calendar = utcCalendar()
    let startOfDay = calendar.startOfDay(for: date)
    for dayOffset in 0...7 {
        guard let day = calendar.date(byAdding: .day, value: dayOffset, to: startOfDay) else {
            continue
        }
        let weekday = calendar.component(.weekday, from: day)
        guard (2...6).contains(weekday) else { continue }
        for hour in openCodeGoPeakBoundaryHours {
            if let candidate = calendar.date(byAdding: .hour, value: hour, to: day), candidate > date {
                return candidate
            }
        }
    }
    return date.addingTimeInterval(3600)
}

func quotaPoolID(for record: QuotaRecord) -> QuotaPoolID? {
    guard QuotaPoolID.agents.contains(record.agent) else { return nil }
    // An account-level Codex status row has no quota pool.
    if record.agent == "codex" && record.window.isEmpty && record.remaining == nil {
        return nil
    }
    let pool: String
    switch record.agent {
    case "agy":
        pool = menuField(record.detail)
    case "codex":
        pool = record.pool.flatMap { $0.isEmpty ? nil : menuField($0) } ?? "codex"
    default:
        pool = ""
    }
    return QuotaPoolID(agent: record.agent, pool: pool)
}

func orderedQuotaRecords(_ records: [QuotaRecord]) -> [QuotaRecord] {
    records.sorted(by: quotaRecordOrder)
}

func quotaMeters(from records: [QuotaRecord]) -> [QuotaMeter] {
    var meters: [QuotaPoolID: QuotaMeter] = [:]
    for record in records {
        guard let id = quotaPoolID(for: record) else { continue }
        var meter = meters[id] ?? QuotaMeter(id: id)
        if let remaining = record.remaining, (0...1).contains(remaining) {
            switch record.window.lowercased() {
            case "weekly":
                meter.weekly = min(meter.weekly ?? remaining, remaining)
            case "5h" where record.agent != "grok":
                meter.fiveHour = min(meter.fiveHour ?? remaining, remaining)
            case "monthly":
                meter.monthly = min(meter.monthly ?? remaining, remaining)
            default:
                break
            }
        }
        meters[id] = meter
    }
    return meters.keys.sorted(by: poolOrder).compactMap { meters[$0] }
}

public struct MenuBarPoolSelection: Sendable {
    public static let limit = 3
    private static let defaultsKey = "menuBarPools"
    private var custom: [QuotaPoolID]?
    private var automatic: [QuotaPoolID] = []
    private var available: [QuotaMeter] = []
    private var installedAgents: Set<String>?

    public init(defaults: UserDefaults) {
        if let stored = defaults.array(forKey: Self.defaultsKey) as? [[String: String]] {
            var seen: Set<QuotaPoolID> = []
            custom = Array(stored.compactMap { item -> QuotaPoolID? in
                guard let agent = item["agent"], QuotaPoolID.agents.contains(agent),
                      let pool = item["pool"] else { return nil }
                let id = QuotaPoolID(agent: agent, pool: pool)
                return seen.insert(id).inserted ? id : nil
            }.prefix(Self.limit)).sorted(by: poolOrder)
        }
    }

    private var selected: [QuotaPoolID] {
        (custom ?? automatic).filter { installedAgents?.contains($0.agent) ?? true }
    }

    public var meters: [QuotaMeter] {
        selected.map { id in available.first { $0.id == id } ?? QuotaMeter(id: id) }
    }

    public mutating func update(meters: [QuotaMeter], installedAgents: Set<String>?) {
        available = meters
        if let installedAgents {
            self.installedAgents = installedAgents.union(meters.map { $0.id.agent })
        }
        guard custom == nil else { return }
        let candidates = Set(meters.map(\.id)).union(selected).sorted(by: poolOrder)
        var seen: Set<String> = []
        let firstPerAgent = candidates.filter { seen.insert($0.agent).inserted }
        let extra = candidates.filter { !firstPerAgent.contains($0) }
        automatic = Array((firstPerAgent + extra).prefix(Self.limit)).sorted(by: poolOrder)
    }

    public mutating func toggle(_ id: QuotaPoolID, defaults: UserDefaults) {
        var next = selected
        if let index = next.firstIndex(of: id) {
            next.remove(at: index)
        } else {
            guard next.count < Self.limit, available.contains(where: { $0.id == id }) else { return }
            next.append(id)
        }
        next.sort(by: poolOrder)
        custom = next
        defaults.set(next.map { ["agent": $0.agent, "pool": $0.pool] }, forKey: Self.defaultsKey)
    }

    public var submenu: QuotaMenuEntry {
        let selected = self.selected
        let availableIDs = Set(available.map(\.id))
        let choices = availableIDs.union(selected).sorted(by: poolOrder)
        let entries: [QuotaMenuEntry] = choices.map { id in
            let checked = selected.contains(id)
            let title = availableIDs.contains(id) ? id.title : "\(id.title) (unavailable)"
            return .option(
                title: title,
                action: .toggleMenuBarPool(id),
                checked: checked,
                enabled: checked || selected.count < Self.limit
            )
        }
        return .submenu(title: "Menu Bar Pools", entries: entries.isEmpty
            ? [.label("No quota pools available")]
            : [.label("Choose up to three pools"), .separator] + entries)
    }
}

private func quotaRecordOrder(_ lhs: QuotaRecord, _ rhs: QuotaRecord) -> Bool {
    if lhs.agent != rhs.agent {
        return agentOrder(lhs.agent, rhs.agent)
    }
    switch (quotaPoolID(for: lhs), quotaPoolID(for: rhs)) {
    case let (lhsPool?, rhsPool?):
        return poolOrder(lhsPool, rhsPool)
    case (.some, .none):
        return true
    case (.none, .some), (.none, .none):
        return false
    }
}

private func agentOrder(_ lhs: String, _ rhs: String) -> Bool {
    let agents = QuotaPoolID.agents
    let lhsIndex = agents.firstIndex(of: lhs) ?? agents.count
    let rhsIndex = agents.firstIndex(of: rhs) ?? agents.count
    if lhsIndex != rhsIndex {
        return lhsIndex < rhsIndex
    }
    return lhs < rhs
}

private func poolOrder(_ lhs: QuotaPoolID, _ rhs: QuotaPoolID) -> Bool {
    if lhs.agent != rhs.agent {
        return agentOrder(lhs.agent, rhs.agent)
    }
    if lhs.agent == "codex", (lhs.pool == "codex") != (rhs.pool == "codex") {
        return lhs.pool == "codex"
    }
    return lhs.pool < rhs.pool
}
