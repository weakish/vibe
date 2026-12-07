import Foundation

public struct ContactCard: Equatable, Sendable {
    public var fullName: String
    public var phones: [String]
    public var emails: [String]

    public init(fullName: String, phones: [String] = [], emails: [String] = []) {
        self.fullName = fullName
        self.phones = phones
        self.emails = emails
    }
}

public func parseVCards(_ source: String) -> [ContactCard] {
    let lines = unfoldedLines(source)
    var cards = [ContactCard]()
    var current: ContactBuilder?
    for line in lines {
        let upper = line.uppercased()
        if upper == "BEGIN:VCARD" {
            current = ContactBuilder()
            continue
        }
        guard var builder = current else { continue }
        if upper == "END:VCARD" {
            cards.append(builder.card())
            current = nil
            continue
        }
        guard let property = splitProperty(line) else { continue }
        switch property.name {
        case "FN":
            builder.fullName = property.value
        case "N":
            builder.structuredName = property.value
        case "TEL":
            if !property.value.isEmpty { builder.phones.append(property.value) }
        case "EMAIL":
            if !property.value.isEmpty { builder.emails.append(property.value) }
        default:
            break
        }
        current = builder
    }
    return cards
}

public func vCard(from card: ContactCard) -> String {
    var lines = ["BEGIN:VCARD", "VERSION:3.0", "FN:\(escapeVCard(card.fullName))"]
    for phone in card.phones where !phone.isEmpty {
        lines.append("TEL:\(escapeVCard(phone))")
    }
    for email in card.emails where !email.isEmpty {
        lines.append("EMAIL:\(escapeVCard(email))")
    }
    lines.append("END:VCARD")
    return lines.joined(separator: "\r\n") + "\r\n"
}

public func readAddressBook(database: URL) throws -> [ContactCard] {
    try SQLite.listPeople(path: database.path).map { person in
        let name = [person.first, person.last].filter { !$0.isEmpty }.joined(separator: " ")
        let fullName = name.isEmpty ? person.organization : name
        return ContactCard(
            fullName: fullName,
            phones: person.phone.isEmpty ? [] : [person.phone],
            emails: person.email.isEmpty ? [] : [person.email]
        )
    }
}

private struct ContactBuilder {
    var fullName = ""
    var structuredName = ""
    var phones = [String]()
    var emails = [String]()

    func card() -> ContactCard {
        let name: String
        if !fullName.isEmpty {
            name = fullName
        } else {
            let parts = structuredName.split(separator: ";", omittingEmptySubsequences: false).map(String.init)
            let last = parts.indices.contains(0) ? parts[0] : ""
            let first = parts.indices.contains(1) ? parts[1] : ""
            name = [first, last].filter { !$0.isEmpty }.joined(separator: " ")
        }
        return ContactCard(fullName: name, phones: phones, emails: emails)
    }
}

private func unfoldedLines(_ source: String) -> [String] {
    var lines = [String]()
    for raw in source.split(whereSeparator: \.isNewline) {
        let line = String(raw)
        if (line.hasPrefix(" ") || line.hasPrefix("\t")), !lines.isEmpty {
            lines[lines.count - 1].append(contentsOf: line.dropFirst())
        } else if !line.isEmpty {
            lines.append(line)
        }
    }
    return lines
}

private func splitProperty(_ line: String) -> (name: String, value: String)? {
    var escaped = false
    let characters = Array(line)
    for (offset, character) in characters.enumerated() {
        if escaped {
            escaped = false
            continue
        }
        if character == "\\" {
            escaped = true
            continue
        }
        if character == ":" {
            let name = String(characters[..<offset])
            let value = String(characters[(offset + 1)...])
            let base = name.split(separator: ";").first.map(String.init) ?? name
            return (base.uppercased(), unescapeVCard(value))
        }
    }
    return nil
}

private func unescapeVCard(_ value: String) -> String {
    var result = ""
    var escaped = false
    for character in value {
        if escaped {
            switch character {
            case "n", "N": result.append("\n")
            case ",": result.append(",")
            case ";": result.append(";")
            case "\\": result.append("\\")
            default: result.append(character)
            }
            escaped = false
        } else if character == "\\" {
            escaped = true
        } else {
            result.append(character)
        }
    }
    return result
}

private func escapeVCard(_ value: String) -> String {
    let normalized = value.replacingOccurrences(of: "\r\n", with: "\n")
        .replacingOccurrences(of: "\r", with: "\n")
    var result = ""
    for character in normalized {
        switch character {
        case "\\": result.append("\\\\")
        case ";": result.append("\\;")
        case ",": result.append("\\,")
        case "\n": result.append("\\n")
        default: result.append(character)
        }
    }
    return result
}
