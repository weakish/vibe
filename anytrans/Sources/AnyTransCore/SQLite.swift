import CAnyTransSQL
import Foundation

struct SQLFileRow {
    var fileID: String
    var domain: String
    var relativePath: String
    var flags: Int32
}

struct SQLMessageRow {
    var body: String
    var address: String
    var appleDate: Int64
    var fromMe: Bool
}

struct SQLPersonRow {
    var rowID: Int64
    var first: String
    var last: String
    var organization: String
    var phone: String
    var email: String
}

enum SQLite {
    static func withDatabase<T>(path: String, readonly: Bool, _ body: (OpaquePointer) throws -> T) throws -> T {
        var db: OpaquePointer?
        var error: UnsafeMutablePointer<CChar>?
        let rc = at_sql_open(path, readonly ? 1 : 0, &db, &error)
        guard rc == 0, let opened = db else {
            throw AnyTransError(message: takeError(error))
        }
        defer { at_sql_close(opened) }
        return try body(opened)
    }

    static func execute(path: String, sql: String) throws {
        try withDatabase(path: path, readonly: false) { db in
            try exec(db, sql)
        }
    }

    static func exec(_ db: OpaquePointer, _ sql: String) throws {
        var error: UnsafeMutablePointer<CChar>?
        if at_sql_exec(db, sql, &error) != 0 {
            throw AnyTransError(message: takeError(error))
        }
    }

    static func listFiles(path: String) throws -> [SQLFileRow] {
        try withDatabase(path: path, readonly: true) { db in
            var rows: UnsafeMutablePointer<at_file_row>?
            var count: Int32 = 0
            var error: UnsafeMutablePointer<CChar>?
            if at_sql_list_files(db, &rows, &count, &error) != 0 {
                throw AnyTransError(message: takeError(error))
            }
            defer { at_sql_files_free(rows, count) }
            guard let rows, count > 0 else { return [] }
            return (0..<Int(count)).map { index in
                let row = rows[index]
                return SQLFileRow(
                    fileID: copyString(row.file_id),
                    domain: copyString(row.domain),
                    relativePath: copyString(row.relative_path),
                    flags: row.flags
                )
            }
        }
    }

    static func listMessages(path: String) throws -> [SQLMessageRow] {
        try withDatabase(path: path, readonly: true) { db in
            var rows: UnsafeMutablePointer<at_sms_row>?
            var count: Int32 = 0
            var error: UnsafeMutablePointer<CChar>?
            if at_sql_list_sms(db, &rows, &count, &error) != 0 {
                throw AnyTransError(message: takeError(error))
            }
            defer { at_sql_sms_free(rows, count) }
            guard let rows, count > 0 else { return [] }
            return (0..<Int(count)).map { index in
                let row = rows[index]
                return SQLMessageRow(
                    body: copyString(row.body),
                    address: copyString(row.address),
                    appleDate: row.apple_date,
                    fromMe: row.from_me != 0
                )
            }
        }
    }

    static func listPeople(path: String) throws -> [SQLPersonRow] {
        try withDatabase(path: path, readonly: true) { db in
            var rows: UnsafeMutablePointer<at_person_row>?
            var count: Int32 = 0
            var error: UnsafeMutablePointer<CChar>?
            if at_sql_list_people(db, &rows, &count, &error) != 0 {
                throw AnyTransError(message: takeError(error))
            }
            defer { at_sql_people_free(rows, count) }
            guard let rows, count > 0 else { return [] }
            return (0..<Int(count)).map { index in
                let row = rows[index]
                return SQLPersonRow(
                    rowID: row.rowid,
                    first: copyString(row.first),
                    last: copyString(row.last),
                    organization: copyString(row.organization),
                    phone: copyString(row.phone),
                    email: copyString(row.email)
                )
            }
        }
    }
}

private func takeError(_ pointer: UnsafeMutablePointer<CChar>?) -> String {
    guard let pointer else { return "unknown database error" }
    defer { at_sql_string_free(pointer) }
    let value = String(cString: pointer)
    return value.isEmpty ? "unknown database error" : value
}

private func copyString(_ pointer: UnsafeMutablePointer<CChar>?) -> String {
    guard let pointer else { return "" }
    return String(cString: pointer)
}
