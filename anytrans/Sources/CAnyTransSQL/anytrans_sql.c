#include "anytrans_sql.h"

#include <sqlite3.h>
#include <stdlib.h>
#include <string.h>

struct at_sql {
    sqlite3 *db;
};

static int fail(char **err, const char *message) {
    if (err != NULL) {
        *err = strdup(message != NULL ? message : "sqlite error");
    }
    return 1;
}

static char *copy_text(const unsigned char *value) {
    if (value == NULL) {
        return strdup("");
    }
    return strdup((const char *)value);
}

int at_sql_open(const char *path, int readonly, at_sql **out, char **err) {
    sqlite3 *raw = NULL;
    int flags = readonly ? SQLITE_OPEN_READONLY : (SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE);
    int rc = sqlite3_open_v2(path, &raw, flags, NULL);
    if (rc != SQLITE_OK) {
        int failed = fail(err, raw != NULL ? sqlite3_errmsg(raw) : "cannot open database");
        if (raw != NULL) {
            sqlite3_close(raw);
        }
        return failed;
    }
    sqlite3_busy_timeout(raw, 2000);
    at_sql *db = calloc(1, sizeof(*db));
    if (db == NULL) {
        sqlite3_close(raw);
        return fail(err, "out of memory");
    }
    db->db = raw;
    *out = db;
    return 0;
}

void at_sql_close(at_sql *db) {
    if (db == NULL) {
        return;
    }
    sqlite3_close(db->db);
    free(db);
}

void at_sql_string_free(char *value) {
    free(value);
}

int at_sql_exec(at_sql *db, const char *sql, char **err) {
    char *message = NULL;
    int rc = sqlite3_exec(db->db, sql, NULL, NULL, &message);
    if (rc != SQLITE_OK) {
        int failed = fail(err, message != NULL ? message : sqlite3_errmsg(db->db));
        sqlite3_free(message);
        return failed;
    }
    return 0;
}

int at_sql_list_files(at_sql *db, at_file_row **out, int32_t *count, char **err) {
    const char *sql = "SELECT fileID, domain, relativePath, flags FROM Files";
    sqlite3_stmt *stmt = NULL;
    int rc = sqlite3_prepare_v2(db->db, sql, -1, &stmt, NULL);
    if (rc != SQLITE_OK) {
        return fail(err, sqlite3_errmsg(db->db));
    }
    int32_t capacity = 16;
    int32_t used = 0;
    at_file_row *rows = calloc((size_t)capacity, sizeof(*rows));
    if (rows == NULL) {
        sqlite3_finalize(stmt);
        return fail(err, "out of memory");
    }
    while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
        if (used == capacity) {
            capacity *= 2;
            at_file_row *grown = realloc(rows, (size_t)capacity * sizeof(*rows));
            if (grown == NULL) {
                at_sql_files_free(rows, used);
                sqlite3_finalize(stmt);
                return fail(err, "out of memory");
            }
            rows = grown;
        }
        rows[used].file_id = copy_text(sqlite3_column_text(stmt, 0));
        rows[used].domain = copy_text(sqlite3_column_text(stmt, 1));
        rows[used].relative_path = copy_text(sqlite3_column_text(stmt, 2));
        rows[used].flags = (int32_t)sqlite3_column_int(stmt, 3);
        used += 1;
    }
    sqlite3_finalize(stmt);
    if (rc != SQLITE_DONE) {
        at_sql_files_free(rows, used);
        return fail(err, sqlite3_errmsg(db->db));
    }
    *out = rows;
    *count = used;
    return 0;
}

void at_sql_files_free(at_file_row *rows, int32_t count) {
    if (rows == NULL) {
        return;
    }
    for (int32_t i = 0; i < count; i += 1) {
        free(rows[i].file_id);
        free(rows[i].domain);
        free(rows[i].relative_path);
    }
    free(rows);
}

int at_sql_list_sms(at_sql *db, at_sms_row **out, int32_t *count, char **err) {
    const char *sql =
        "SELECT COALESCE(m.text, ''), COALESCE(h.id, ''), "
        "COALESCE(m.date, 0), COALESCE(m.is_from_me, 0) "
        "FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id "
        "ORDER BY m.date";
    sqlite3_stmt *stmt = NULL;
    int rc = sqlite3_prepare_v2(db->db, sql, -1, &stmt, NULL);
    if (rc != SQLITE_OK) {
        return fail(err, sqlite3_errmsg(db->db));
    }
    int32_t capacity = 16;
    int32_t used = 0;
    at_sms_row *rows = calloc((size_t)capacity, sizeof(*rows));
    if (rows == NULL) {
        sqlite3_finalize(stmt);
        return fail(err, "out of memory");
    }
    while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
        if (used == capacity) {
            capacity *= 2;
            at_sms_row *grown = realloc(rows, (size_t)capacity * sizeof(*rows));
            if (grown == NULL) {
                at_sql_sms_free(rows, used);
                sqlite3_finalize(stmt);
                return fail(err, "out of memory");
            }
            rows = grown;
        }
        rows[used].body = copy_text(sqlite3_column_text(stmt, 0));
        rows[used].address = copy_text(sqlite3_column_text(stmt, 1));
        rows[used].apple_date = sqlite3_column_int64(stmt, 2);
        rows[used].from_me = (int32_t)sqlite3_column_int(stmt, 3);
        used += 1;
    }
    sqlite3_finalize(stmt);
    if (rc != SQLITE_DONE) {
        at_sql_sms_free(rows, used);
        return fail(err, sqlite3_errmsg(db->db));
    }
    *out = rows;
    *count = used;
    return 0;
}

void at_sql_sms_free(at_sms_row *rows, int32_t count) {
    if (rows == NULL) {
        return;
    }
    for (int32_t i = 0; i < count; i += 1) {
        free(rows[i].body);
        free(rows[i].address);
    }
    free(rows);
}

int at_sql_list_people(at_sql *db, at_person_row **out, int32_t *count, char **err) {
    const char *sql =
        "SELECT ROWID, COALESCE(First, ''), COALESCE(Last, ''), COALESCE(Organization, '') "
        "FROM ABPerson ORDER BY ROWID";
    sqlite3_stmt *stmt = NULL;
    int rc = sqlite3_prepare_v2(db->db, sql, -1, &stmt, NULL);
    if (rc != SQLITE_OK) {
        return fail(err, sqlite3_errmsg(db->db));
    }
    int32_t capacity = 16;
    int32_t used = 0;
    at_person_row *rows = calloc((size_t)capacity, sizeof(*rows));
    if (rows == NULL) {
        sqlite3_finalize(stmt);
        return fail(err, "out of memory");
    }
    while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
        if (used == capacity) {
            capacity *= 2;
            at_person_row *grown = realloc(rows, (size_t)capacity * sizeof(*rows));
            if (grown == NULL) {
                at_sql_people_free(rows, used);
                sqlite3_finalize(stmt);
                return fail(err, "out of memory");
            }
            rows = grown;
        }
        rows[used].rowid = sqlite3_column_int64(stmt, 0);
        rows[used].first = copy_text(sqlite3_column_text(stmt, 1));
        rows[used].last = copy_text(sqlite3_column_text(stmt, 2));
        rows[used].organization = copy_text(sqlite3_column_text(stmt, 3));
        rows[used].phone = strdup("");
        rows[used].email = strdup("");
        used += 1;
    }
    sqlite3_finalize(stmt);
    if (rc != SQLITE_DONE) {
        at_sql_people_free(rows, used);
        return fail(err, sqlite3_errmsg(db->db));
    }

    const char *phones =
        "SELECT record_id, property, COALESCE(value, '') FROM ABMultiValue ORDER BY record_id";
    sqlite3_stmt *phone_stmt = NULL;
    rc = sqlite3_prepare_v2(db->db, phones, -1, &phone_stmt, NULL);
    if (rc == SQLITE_OK) {
        while ((rc = sqlite3_step(phone_stmt)) == SQLITE_ROW) {
            sqlite3_int64 record = sqlite3_column_int64(phone_stmt, 0);
            int property = sqlite3_column_int(phone_stmt, 1);
            int32_t index = -1;
            for (int32_t i = 0; i < used; i += 1) {
                if (rows[i].rowid == record) {
                    index = i;
                    break;
                }
            }
            if (index < 0) {
                continue;
            }
            char *value = copy_text(sqlite3_column_text(phone_stmt, 2));
            /* AddressBook.sqlitedb: property 3 is a phone, 4 is an email. */
            if (property == 3) {
                free(rows[index].phone);
                rows[index].phone = value;
            } else if (property == 4) {
                free(rows[index].email);
                rows[index].email = value;
            } else {
                free(value);
            }
        }
        sqlite3_finalize(phone_stmt);
        if (rc != SQLITE_DONE) {
            at_sql_people_free(rows, used);
            return fail(err, sqlite3_errmsg(db->db));
        }
    }

    *out = rows;
    *count = used;
    return 0;
}

void at_sql_people_free(at_person_row *rows, int32_t count) {
    if (rows == NULL) {
        return;
    }
    for (int32_t i = 0; i < count; i += 1) {
        free(rows[i].first);
        free(rows[i].last);
        free(rows[i].organization);
        free(rows[i].phone);
        free(rows[i].email);
    }
    free(rows);
}
