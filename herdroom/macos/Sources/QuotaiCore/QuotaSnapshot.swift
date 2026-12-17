import Foundation

public struct QuotaPresentation: Equatable, Sendable {
    public var meters: [QuotaMeter]
    var records: [QuotaRecord]
    public var skipLines: [String]
    public var errorLines: [String]
    var updatedByAgent: [String: Date] = [:]
    var staleAgents: Set<String> = []

    public static let idle = QuotaPresentation(
        meters: [],
        records: [],
        skipLines: [],
        errorLines: []
    )
}

public enum QuotaRunFailure: Equatable, Sendable {
    case timedOut
    case couldNotStart(String)
    case pythonNotFound
    case scriptNotFound
    case scriptOverrideMissing(String)
    case pythonOverrideMissing(String)
    case unreadableOutput(String)
}

public enum QuotaMenuAction: Equatable, Sendable {
    case refresh
    case quit
    case setRefreshSchedule(RefreshSchedule)
    case toggleRefreshOnOpen
    case toggleMenuBarPool(QuotaPoolID)
    case configureOpenCodeGoKey
}

public enum QuotaMenuEntry: Equatable, Sendable {
    case label(String)
    case button(title: String, action: QuotaMenuAction, enabled: Bool)
    case option(title: String, action: QuotaMenuAction, checked: Bool, enabled: Bool = true)
    case submenu(title: String, entries: [QuotaMenuEntry])
    case separator
}

struct QuotaRecord: Equatable, Decodable, Sendable {
    var agent: String
    var window: String
    var remaining: Double?
    var resets: Date?
    var detail: String
    var pool: String?

    enum CodingKeys: String, CodingKey {
        case agent, window, remaining, resets, detail, pool
    }

    init(agent: String, window: String, remaining: Double?, resets: Date?, detail: String) {
        self.agent = agent
        self.window = window
        self.remaining = remaining
        self.resets = resets
        self.detail = detail
    }

    init(from decoder: Decoder) throws {
        var values = try decoder.container(keyedBy: CodingKeys.self)
        agent = try values.decode(String.self, forKey: .agent)
        window = try values.decode(String.self, forKey: .window)
        detail = try values.decode(String.self, forKey: .detail)
        remaining = try decodeNullable(&values, key: .remaining, as: Double.self)
        let resetTimestamp = try decodeNullable(&values, key: .resets, as: String.self)
        resets = resetTimestamp.flatMap { try? Date.ISO8601FormatStyle().parse($0) }
        pool = try values.decodeIfPresent(String.self, forKey: .pool)
    }
}

struct QuotaJSONError: Error, Equatable, CustomStringConvertible {
    var description: String

    init(_ description: String) {
        self.description = description
    }
}

// Same display as quota.py format_remaining: half-even to one decimal,
// then drop a trailing .0. The em dash is the CLI's missing value.
func formatRemaining(_ remaining: Double?) -> String {
    guard let remaining else { return "—" }
    let percent = remaining * 100
    guard percent.isFinite else { return "—" }
    let text = String(format: "%.1f", percent)
    if text == "-0.0" { return "0%" }
    return (text.hasSuffix(".0") ? String(text.dropLast(2)) : text) + "%"
}

public func menuEntries(
    presentation: QuotaPresentation,
    refreshing: Bool,
    scheduleNote: String? = nil,
    refreshSelection: RefreshSchedule? = .interval(defaultRefreshInterval),
    refreshOnOpen: Bool = false,
    poolSubmenu: QuotaMenuEntry? = nil,
    openCodeGoKeyEntry: QuotaMenuEntry? = nil,
    now: Date = Date()
) -> [QuotaMenuEntry] {
    var entries: [QuotaMenuEntry] = []
    let notes = presentation.skipLines + presentation.errorLines
    if presentation.records.isEmpty && notes.isEmpty {
        entries.append(.label(refreshing ? "Refreshing…" : "No quotas"))
    }
    entries.append(contentsOf: orderedQuotaRecords(presentation.records).map { record in
        let text = recordLine(record, now: now)
        guard presentation.staleAgents.contains(record.agent) else { return .label(text) }
        let age = presentation.updatedByAgent[record.agent].map { updateAge(since: $0, now: now) }
        return .label("\(text)  \(age.map { "stale · updated \($0)" } ?? "stale")")
    })
    if !presentation.records.isEmpty && !notes.isEmpty {
        entries.append(.separator)
    }
    entries.append(contentsOf: notes.map { .label($0) })
    entries.append(.separator)
    if let scheduleNote, !scheduleNote.isEmpty {
        entries.append(.label(scheduleNote))
    }
    entries.append(refreshScheduleSubmenu(selection: refreshSelection, refreshOnOpen: refreshOnOpen))
    if let poolSubmenu {
        entries.append(poolSubmenu)
    }
    if let openCodeGoKeyEntry {
        entries.append(openCodeGoKeyEntry)
    }
    if let latestUpdate = presentation.updatedByAgent.values.max() {
        let age = updateAge(since: latestUpdate, now: now)
        entries.append(.label(refreshing ? "Refreshing… · last updated \(age)" : "Updated \(age)"))
    }
    entries.append(.button(
        title: refreshing ? "Refreshing…" : "Refresh",
        action: .refresh,
        enabled: !refreshing
    ))
    entries.append(.button(title: "Quit", action: .quit, enabled: true))
    return entries
}

public let defaultRefreshInterval: TimeInterval = 15 * 60

// Foundation uses 100 µs as its fallback interval. Core Foundation caps
// repeat intervals above 504,911,232 seconds when arming the timer.
private let schedulableRefreshIntervals: ClosedRange<TimeInterval> = 0.0001...504_911_232

public enum RefreshIntervalResolution: Equatable, Sendable {
    case interval(TimeInterval)
    case off
    case invalid(String)
}

// A bare number is minutes. A suffix selects the unit: s, m, h, and the
// longer names second(s), minute(s), and hour(s).
public func resolveRefreshInterval(environment: [String: String]) -> RefreshIntervalResolution {
    guard let raw = environment["QUOTAI_REFRESH_INTERVAL"] else {
        return .interval(defaultRefreshInterval)
    }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty {
        return .interval(defaultRefreshInterval)
    }
    if trimmed.lowercased() == "off" {
        return .off
    }
    guard let seconds = parseRefreshInterval(trimmed) else {
        let shown = truncateMenuLine(
            "Invalid QUOTAI_REFRESH_INTERVAL: \(menuField(trimmed))"
        )
        return .invalid(shown)
    }
    return .interval(seconds)
}

public func refreshIntervalLabel(_ seconds: TimeInterval) -> String {
    if let hours = wholeUnits(seconds, unit: 3600) {
        return hours == 1 ? "Every hour" : "Every \(hours) hours"
    }
    if let minutes = wholeUnits(seconds, unit: 60) {
        return minutes == 1 ? "Every minute" : "Every \(minutes) minutes"
    }
    if let whole = wholeUnits(seconds, unit: 1) {
        return whole == 1 ? "Every second" : "Every \(whole) seconds"
    }
    let text = String(format: "%.1f", seconds)
    let shown = text.hasSuffix(".0") ? String(text.dropLast(2)) : text
    if shown == "1" {
        return "Every second"
    }
    if shown == "0" {
        return "Every <0.1 seconds"
    }
    return "Every \(shown) seconds"
}

public func presentationAfterQuotaRun(
    previous: QuotaPresentation,
    stdout: String,
    stderr: String,
    exitCode: Int32?,
    failure: QuotaRunFailure?,
    installedAgents: Set<String>? = nil,
    now: Date = Date()
) -> QuotaPresentation {
    let split = splitQuotaStderr(stderr)
    var errors = split.errors
    var freshRecords: [QuotaRecord] = []
    if let failure {
        errors.insert(failureLine(failure), at: 0)
    } else {
        let trimmed = stdout.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            if !trimmed.isEmpty {
                freshRecords = try parseQuotaStdout(trimmed)
            }
        } catch let error as QuotaJSONError {
            errors.insert("invalid quota JSON: \(error.description)", at: 0)
        } catch {
            errors.insert("invalid quota JSON", at: 0)
        }
        if let exitCode, exitCode != 0, errors.isEmpty {
            errors.append("quota.py exited \(exitCode)")
        }
    }
    let refreshedAgents = Set(freshRecords.map(\.agent))
    let cachedRecords = errors.isEmpty && split.skips.isEmpty ? [] : previous.records.filter { record in
        !refreshedAgents.contains(record.agent) && (installedAgents?.contains(record.agent) ?? true)
    }
    let staleAgents = Set(cachedRecords.map(\.agent))
    var updatedByAgent = previous.updatedByAgent.filter { staleAgents.contains($0.key) }
    for agent in refreshedAgents {
        updatedByAgent[agent] = now
    }
    return QuotaPresentation(
        meters: quotaMeters(from: freshRecords),
        records: orderedQuotaRecords(freshRecords + cachedRecords),
        skipLines: split.skips,
        errorLines: errors,
        updatedByAgent: updatedByAgent,
        staleAgents: staleAgents
    )
}

func parseQuotaStdout(_ text: String) throws -> [QuotaRecord] {
    guard let data = text.data(using: .utf8) else {
        throw QuotaJSONError(expectedQuotaArray)
    }
    do {
        return try JSONDecoder().decode([QuotaRecord].self, from: data)
    } catch {
        throw QuotaJSONError(expectedQuotaArray)
    }
}

private let expectedQuotaArray = "expected an array of quota rows"
private let menuLineLimit = 160

func recordLine(_ record: QuotaRecord, now: Date) -> String {
    var parts = [menuField(record.agent)]
    let window = menuField(record.window)
    if !window.isEmpty {
        parts.append(window)
    }
    parts.append(formatRemaining(record.remaining))
    parts.append(resetCountdown(record.resets, now: now))
    let detail = menuField(record.detail)
    if !detail.isEmpty {
        parts.append(detail)
    }
    return parts.joined(separator: "  ")
}

private func resetCountdown(_ date: Date?, now: Date) -> String {
    guard let date else { return "—" }
    let remaining = date.timeIntervalSince(now)
    guard remaining > 0 else { return "due" }
    guard remaining >= 60 else { return "<1m" }
    guard let minutes = Int(exactly: (remaining / 60).rounded(.down)) else { return "—" }
    return compactDuration(minutes: minutes)
}

private func updateAge(since date: Date, now: Date) -> String {
    let elapsed = now.timeIntervalSince(date)
    guard elapsed >= 60, let minutes = Int(exactly: (elapsed / 60).rounded(.down)) else { return "just now" }
    return "\(compactDuration(minutes: minutes)) ago"
}

private func compactDuration(minutes: Int) -> String {
    let units = [(minutes / 1440, "d"), (minutes / 60 % 24, "h"), (minutes % 60, "m")]
    return units.filter { $0.0 > 0 }.prefix(2).map { value, suffix in
        "\(value)\(suffix)"
    }.joined()
}

func splitQuotaStderr(_ stderr: String) -> (skips: [String], errors: [String]) {
    var skips: [String] = []
    var errors: [String] = []
    var other: [String] = []
    for line in stderrLines(stderr) {
        if line.hasPrefix("skip ") {
            skips.append(line)
        } else if isQuotaErrorLine(line) {
            errors.append(line)
        } else {
            other.append(line)
        }
    }
    // quota.py dumps the grok TUI to stderr before the `grok:` error. The
    // menu keeps the error line. A dump with no error line stays as one row.
    if errors.isEmpty, let last = other.last {
        errors.append(truncateMenuLine("stderr: \(last)"))
    }
    return (skips, errors)
}

private let refreshIntervalUnits: [(suffix: String, multiplier: TimeInterval)] = [
    ("minutes", 60),
    ("minute", 60),
    ("mins", 60),
    ("min", 60),
    ("hours", 3600),
    ("hour", 3600),
    ("hrs", 3600),
    ("hr", 3600),
    ("seconds", 1),
    ("second", 1),
    ("secs", 1),
    ("sec", 1),
    ("m", 60),
    ("h", 3600),
    ("s", 1),
]

private func parseRefreshInterval(_ text: String) -> TimeInterval? {
    let lowered = text.lowercased()
    var number = lowered
    var multiplier: TimeInterval = 60
    for (suffix, factor) in refreshIntervalUnits where lowered.hasSuffix(suffix) {
        let stem = lowered.dropLast(suffix.count).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !stem.isEmpty else { return nil }
        number = String(stem)
        multiplier = factor
        break
    }
    guard let value = Double(number) else { return nil }
    let seconds = value * multiplier
    guard schedulableRefreshIntervals.contains(seconds) else { return nil }
    return seconds
}

private func wholeUnits(_ seconds: TimeInterval, unit: TimeInterval) -> Int? {
    let count = seconds / unit
    let nearest = count.rounded()
    guard nearest >= 1, nearest < Double(Int.max), abs(count - nearest) < 0.000_001 else {
        return nil
    }
    return Int(nearest)
}

func menuField(_ text: String) -> String {
    text.split(whereSeparator: \.isNewline).map(String.init).joined(separator: " ")
}

private func stderrLines(_ stderr: String) -> [String] {
    stderr.split(whereSeparator: \.isNewline).map { line in
        line.trimmingCharacters(in: .whitespaces)
    }.filter { !$0.isEmpty }
}

private func isQuotaErrorLine(_ line: String) -> Bool {
    if line == "no quota agents available" || line.hasPrefix("quota.py ") {
        return true
    }
    for agent in QuotaPoolID.agents where line.hasPrefix("\(agent): ") {
        return true
    }
    return false
}

private func truncateMenuLine(_ line: String) -> String {
    if line.count <= menuLineLimit {
        return line
    }
    return String(line.prefix(menuLineLimit)) + "…"
}

private func failureLine(_ failure: QuotaRunFailure) -> String {
    switch failure {
    case .timedOut:
        return "quota.py timed out"
    case let .couldNotStart(detail):
        return detail
    case .pythonNotFound:
        return "python3 not found"
    case .scriptNotFound:
        return "quota.py not found. Set QUOTAI_QUOTA_PY to the script path."
    case let .scriptOverrideMissing(path):
        return "QUOTAI_QUOTA_PY does not exist: \(path)"
    case let .pythonOverrideMissing(path):
        return "QUOTAI_PYTHON does not exist: \(path)"
    case let .unreadableOutput(message):
        return message
    }
}

private func decodeNullable<Keys: CodingKey, T: Decodable>(
    _ values: inout KeyedDecodingContainer<Keys>,
    key: Keys,
    as type: T.Type
) throws -> T? {
    guard values.contains(key) else {
        throw DecodingError.keyNotFound(
            key,
            DecodingError.Context(
                codingPath: values.codingPath,
                debugDescription: "missing \(key.stringValue)"
            )
        )
    }
    if try values.decodeNil(forKey: key) {
        return nil
    }
    return try values.decode(type, forKey: key)
}
