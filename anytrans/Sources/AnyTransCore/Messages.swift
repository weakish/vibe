import Foundation

public struct TextMessage: Equatable, Sendable {
    public var address: String
    public var body: String
    public var date: Date
    public var fromMe: Bool

    public init(address: String, body: String, date: Date, fromMe: Bool) {
        self.address = address
        self.body = body
        self.date = date
        self.fromMe = fromMe
    }
}

public func dateFromAppleTimestamp(_ value: Int64) -> Date {
    let seconds: TimeInterval
    if value >= 1_000_000_000_000_000 {
        seconds = TimeInterval(value) / 1_000_000_000
    } else if value >= 100_000_000_000 {
        seconds = TimeInterval(value) / 1_000
    } else {
        seconds = TimeInterval(value)
    }
    return Date(timeIntervalSinceReferenceDate: seconds)
}

public func readTextMessages(database: URL) throws -> [TextMessage] {
    try SQLite.listMessages(path: database.path).map { row in
        TextMessage(
            address: row.address,
            body: row.body,
            date: dateFromAppleTimestamp(row.appleDate),
            fromMe: row.fromMe
        )
    }
}

public func messagesCSV(_ messages: [TextMessage]) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.timeZone = TimeZone(secondsFromGMT: 0)
    formatter.formatOptions = [.withInternetDateTime]
    var lines = ["date,from_me,address,text"]
    for message in messages {
        let fields = [
            formatter.string(from: message.date),
            message.fromMe ? "1" : "0",
            message.address,
            message.body,
        ].map(csvField)
        lines.append(fields.joined(separator: ","))
    }
    return lines.joined(separator: "\n") + "\n"
}

private func csvField(_ value: String) -> String {
    if value.contains(",") || value.contains("\"") || value.contains("\n") || value.contains("\r") {
        return "\"" + value.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }
    return value
}
