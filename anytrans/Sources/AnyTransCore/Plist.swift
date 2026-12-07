import Foundation

public enum PlistValue: Equatable, Sendable {
    case string(String)
    case data(Data)
    case integer(Int64)
    case real(Double)
    case bool(Bool)
    case date(Date)
    case array([PlistValue])
    case dictionary([String: PlistValue])
    case null

    public var string: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    public var bool: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    public var dictionary: [String: PlistValue]? {
        if case .dictionary(let value) = self { return value }
        return nil
    }

    public subscript(key: String) -> PlistValue? {
        dictionary?[key]
    }
}

public func loadPlist(from data: Data) throws -> PlistValue {
    if data.starts(with: Data("bplist00".utf8)) {
        return try BinaryPlist.parse(data)
    }
    guard let text = String(data: data, encoding: .utf8) else {
        throw AnyTransError(message: "property list is not UTF-8")
    }
    return try XMLPlist.parse(text)
}

public func loadPlist(at url: URL) throws -> PlistValue {
    try loadPlist(from: Data(contentsOf: url))
}

enum BinaryPlist {
    static func parse(_ data: Data) throws -> PlistValue {
        var bytes = [UInt8](data)
        guard bytes.count >= 40, bytes.starts(with: Array("bplist00".utf8)) else {
            throw AnyTransError(message: "not a binary property list")
        }
        let trailer = bytes.count - 32
        let offsetSize = Int(bytes[trailer + 6])
        let refSize = Int(bytes[trailer + 7])
        guard (1...8).contains(offsetSize), (1...8).contains(refSize) else {
            throw AnyTransError(message: "unsupported property list sizes")
        }
        guard let objectCount = Int(exactly: try readUInt(bytes, trailer + 8, 8)),
            let top = Int(exactly: try readUInt(bytes, trailer + 16, 8)),
            let table = Int(exactly: try readUInt(bytes, trailer + 24, 8)),
            top < objectCount, (8...trailer).contains(table),
            objectCount <= (trailer - table) / offsetSize
        else {
            throw AnyTransError(message: "property list object table is invalid")
        }
        var offsets = [Int]()
        offsets.reserveCapacity(objectCount)
        for index in 0..<objectCount {
            let value = try readUInt(bytes, table + index * offsetSize, offsetSize)
            guard let offset = Int(exactly: value), (8..<table).contains(offset) else {
                throw AnyTransError(message: "property list object table is invalid")
            }
            offsets.append(offset)
        }
        bytes.removeSubrange(table...)
        var cache = [PlistValue?](repeating: nil, count: objectCount)
        var stack = [Int]()
        return try object(top, bytes: bytes, offsets: offsets, refSize: refSize, cache: &cache, stack: &stack)
    }

    private static func object(
        _ index: Int,
        bytes: [UInt8],
        offsets: [Int],
        refSize: Int,
        cache: inout [PlistValue?],
        stack: inout [Int]
    ) throws -> PlistValue {
        guard offsets.indices.contains(index) else {
            throw AnyTransError(message: "property list reference is out of range")
        }
        if let cached = cache[index] { return cached }
        if stack.contains(index) {
            throw AnyTransError(message: "property list contains a cycle")
        }
        guard stack.count < 256 else {
            throw AnyTransError(message: "property list is nested too deeply")
        }
        var cursor = offsets[index]
        guard bytes.indices.contains(cursor) else {
            throw AnyTransError(message: "truncated property list")
        }
        let marker = bytes[cursor]
        cursor += 1
        let type = marker >> 4
        let info = Int(marker & 0x0f)
        stack.append(index)
        defer { stack.removeLast() }
        let value: PlistValue
        switch type {
        case 0x0:
            switch info {
            case 0x0: value = .null
            case 0x8: value = .bool(false)
            case 0x9: value = .bool(true)
            default: throw AnyTransError(message: "unknown property list marker")
            }
        case 0x1:
            let size = try integerSize(info: info, bytes: bytes, cursor: &cursor)
            value = .integer(try readInt(bytes, cursor, size))
        case 0x2:
            let size = 1 << info
            let bits = try readUInt(bytes, cursor, size)
            value = .real(size == 4 ? Double(Float(bitPattern: UInt32(bits))) : Double(bitPattern: bits))
        case 0x3:
            let bits = try readUInt(bytes, cursor, 8)
            value = .date(Date(timeIntervalSinceReferenceDate: Double(bitPattern: bits)))
        case 0x4:
            let length = try readLength(info, bytes: bytes, cursor: &cursor)
            guard length <= bytes.count - cursor else {
                throw AnyTransError(message: "truncated property list")
            }
            value = .data(Data(bytes[cursor..<(cursor + length)]))
        case 0x5:
            let length = try readLength(info, bytes: bytes, cursor: &cursor)
            guard length <= bytes.count - cursor else {
                throw AnyTransError(message: "truncated property list")
            }
            value = .string(String(decoding: bytes[cursor..<(cursor + length)], as: UTF8.self))
        case 0x6:
            let length = try readLength(info, bytes: bytes, cursor: &cursor)
            guard length <= (bytes.count - cursor) / 2 else {
                throw AnyTransError(message: "truncated property list")
            }
            var units = [UInt16]()
            units.reserveCapacity(length)
            for unit in 0..<length {
                let start = cursor + unit * 2
                units.append((UInt16(bytes[start]) << 8) | UInt16(bytes[start + 1]))
            }
            value = .string(String(utf16CodeUnits: units, count: units.count))
        case 0xA:
            let length = try readLength(info, bytes: bytes, cursor: &cursor)
            guard length <= (bytes.count - cursor) / refSize else {
                throw AnyTransError(message: "truncated property list")
            }
            var items = [PlistValue]()
            items.reserveCapacity(length)
            for item in 0..<length {
                guard let ref = Int(exactly: try readUInt(bytes, cursor + item * refSize, refSize)) else {
                    throw AnyTransError(message: "property list reference is out of range")
                }
                items.append(try object(ref, bytes: bytes, offsets: offsets, refSize: refSize, cache: &cache, stack: &stack))
            }
            value = .array(items)
        case 0xD:
            let length = try readLength(info, bytes: bytes, cursor: &cursor)
            guard length <= (bytes.count - cursor) / (2 * refSize) else {
                throw AnyTransError(message: "truncated property list")
            }
            var dictionary: [String: PlistValue] = [:]
            for item in 0..<length {
                guard let keyRef = Int(exactly: try readUInt(bytes, cursor + item * refSize, refSize)),
                    let valueRef = Int(exactly: try readUInt(bytes, cursor + (length + item) * refSize, refSize))
                else {
                    throw AnyTransError(message: "property list reference is out of range")
                }
                let key = try object(keyRef, bytes: bytes, offsets: offsets, refSize: refSize, cache: &cache, stack: &stack)
                guard let keyString = key.string else {
                    throw AnyTransError(message: "property list key is not a string")
                }
                dictionary[keyString] = try object(
                    valueRef, bytes: bytes, offsets: offsets, refSize: refSize, cache: &cache, stack: &stack
                )
            }
            value = .dictionary(dictionary)
        default:
            throw AnyTransError(message: "unknown property list marker")
        }
        cache[index] = value
        return value
    }

    private static func integerSize(info: Int, bytes: [UInt8], cursor: inout Int) throws -> Int {
        if info != 0xF {
            return 1 << info
        }
        return try readLength(info, bytes: bytes, cursor: &cursor)
    }

    private static func readLength(_ info: Int, bytes: [UInt8], cursor: inout Int) throws -> Int {
        if info != 0xF {
            return info
        }
        guard bytes.indices.contains(cursor) else {
            throw AnyTransError(message: "truncated property list")
        }
        let marker = bytes[cursor]
        cursor += 1
        guard marker >> 4 == 0x1 else {
            throw AnyTransError(message: "property list length is not an integer")
        }
        let size = 1 << Int(marker & 0x0f)
        let length = try readUInt(bytes, cursor, size)
        cursor += size
        guard let result = Int(exactly: length) else {
            throw AnyTransError(message: "property list length is out of range")
        }
        return result
    }

    private static func readUInt(_ bytes: [UInt8], _ offset: Int, _ size: Int) throws -> UInt64 {
        guard size > 0, size <= 8, offset >= 0, offset <= bytes.count - size else {
            throw AnyTransError(message: "truncated property list")
        }
        var value: UInt64 = 0
        for index in 0..<size {
            value = (value << 8) | UInt64(bytes[offset + index])
        }
        return value
    }

    private static func readInt(_ bytes: [UInt8], _ offset: Int, _ size: Int) throws -> Int64 {
        let unsigned = try readUInt(bytes, offset, size)
        if size < 8 {
            let shift = 64 - size * 8
            return Int64(bitPattern: unsigned << shift) >> shift
        }
        return Int64(bitPattern: unsigned)
    }
}

enum XMLPlist {
    static func parse(_ text: String) throws -> PlistValue {
        var parser = Parser(text)
        try parser.skipPreamble()
        guard parser.consumeOpen("plist") else {
            throw AnyTransError(message: "property list is missing plist")
        }
        let value = try parser.parseValue()
        guard parser.consumeClose("plist") else {
            throw AnyTransError(message: "property list is missing its closing tag")
        }
        return value
    }

    struct Parser {
        let text: String
        var index: String.Index
        private var depth = 0

        init(_ text: String) {
            self.text = text
            index = text.startIndex
        }

        mutating func skipPreamble() throws {
            while index < text.endIndex {
                skipWhitespace()
                if text[index...].hasPrefix("<?") {
                    guard let end = text[index...].range(of: "?>") else {
                        throw AnyTransError(message: "truncated property list")
                    }
                    index = end.upperBound
                    continue
                }
                if text[index...].hasPrefix("<!") {
                    guard let end = text[index...].firstIndex(of: ">") else {
                        throw AnyTransError(message: "truncated property list")
                    }
                    index = text.index(after: end)
                    continue
                }
                return
            }
        }

        mutating func parseValue() throws -> PlistValue {
            guard depth < 256 else {
                throw AnyTransError(message: "property list is nested too deeply")
            }
            depth += 1
            defer { depth -= 1 }
            skipWhitespace()
            if consumeEmpty("dict") { return .dictionary([:]) }
            if consumeEmpty("array") { return .array([]) }
            if consumeOpen("dict") { return .dictionary(try parseDictionary()) }
            if consumeOpen("array") { return .array(try parseArray()) }
            if consumeEmpty("true") { return .bool(true) }
            if consumeEmpty("false") { return .bool(false) }
            if let text = try consumeText("string") { return .string(decodeEntities(text)) }
            if let text = try consumeText("integer") {
                guard let value = Int64(text.trimmingCharacters(in: .whitespacesAndNewlines)) else {
                    throw AnyTransError(message: "property list integer is invalid")
                }
                return .integer(value)
            }
            if let text = try consumeText("real") {
                guard let value = Double(text.trimmingCharacters(in: .whitespacesAndNewlines)) else {
                    throw AnyTransError(message: "property list number is invalid")
                }
                return .real(value)
            }
            if let text = try consumeText("date") {
                let formatter = ISO8601DateFormatter()
                guard let date = formatter.date(from: text.trimmingCharacters(in: .whitespacesAndNewlines)) else {
                    throw AnyTransError(message: "property list date is invalid")
                }
                return .date(date)
            }
            if let text = try consumeText("data") {
                guard let data = Data(base64Encoded: text, options: .ignoreUnknownCharacters) else {
                    throw AnyTransError(message: "property list data is invalid")
                }
                return .data(data)
            }
            throw AnyTransError(message: "unsupported property list value")
        }

        mutating func parseDictionary() throws -> [String: PlistValue] {
            var result: [String: PlistValue] = [:]
            while true {
                skipWhitespace()
                if consumeClose("dict") { return result }
                guard let key = try consumeText("key") else {
                    throw AnyTransError(message: "property list dictionary is missing a key")
                }
                result[decodeEntities(key)] = try parseValue()
            }
        }

        mutating func parseArray() throws -> [PlistValue] {
            var result: [PlistValue] = []
            while true {
                skipWhitespace()
                if consumeClose("array") { return result }
                result.append(try parseValue())
            }
        }

        mutating func consumeOpen(_ name: String) -> Bool {
            skipWhitespace()
            let token = "<\(name)>"
            let empty = "<\(name)/>"
            if text[index...].hasPrefix(empty) {
                return false
            }
            if text[index...].hasPrefix(token) {
                index = text.index(index, offsetBy: token.count)
                return true
            }
            let prefixed = "<\(name) "
            if text[index...].hasPrefix(prefixed) {
                guard let end = text[index...].firstIndex(of: ">") else { return false }
                let tag = text[index..<text.index(after: end)]
                if tag.hasSuffix("/>") { return false }
                index = text.index(after: end)
                return true
            }
            return false
        }

        mutating func consumeClose(_ name: String) -> Bool {
            skipWhitespace()
            let token = "</\(name)>"
            guard text[index...].hasPrefix(token) else { return false }
            index = text.index(index, offsetBy: token.count)
            return true
        }

        mutating func consumeEmpty(_ name: String) -> Bool {
            skipWhitespace()
            for token in ["<\(name)/>", "<\(name) />", "<\(name)></\(name)>"] {
                if text[index...].hasPrefix(token) {
                    index = text.index(index, offsetBy: token.count)
                    return true
                }
            }
            return false
        }

        mutating func consumeText(_ name: String) throws -> String? {
            skipWhitespace()
            if consumeEmpty(name) { return "" }
            guard consumeOpen(name) else { return nil }
            guard let end = text[index...].range(of: "</\(name)>") else {
                throw AnyTransError(message: "truncated property list")
            }
            let value = String(text[index..<end.lowerBound])
            index = end.upperBound
            return value
        }

        mutating func skipWhitespace() {
            while index < text.endIndex, text[index].isWhitespace {
                index = text.index(after: index)
            }
        }
    }
}

private func decodeEntities(_ text: String) -> String {
    var result = ""
    var index = text.startIndex
    while index < text.endIndex {
        if text[index] == "&" {
            guard let end = text[index...].firstIndex(of: ";") else {
                result.append(text[index])
                index = text.index(after: index)
                continue
            }
            let token = String(text[text.index(after: index)..<end])
            switch token {
            case "lt": result.append("<")
            case "gt": result.append(">")
            case "amp": result.append("&")
            case "apos": result.append("'")
            case "quot": result.append("\"")
            default:
                if token.hasPrefix("#x"), let scalar = UInt32(token.dropFirst(2), radix: 16), let unicode = Unicode.Scalar(scalar) {
                    result.append(Character(unicode))
                } else if token.hasPrefix("#"), let scalar = UInt32(token.dropFirst()), let unicode = Unicode.Scalar(scalar) {
                    result.append(Character(unicode))
                } else {
                    result.append("&")
                    result.append(token)
                    result.append(";")
                }
            }
            index = text.index(after: end)
        } else {
            result.append(text[index])
            index = text.index(after: index)
        }
    }
    return result
}
