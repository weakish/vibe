#ifndef ANYTRANS_SQL_H
#define ANYTRANS_SQL_H

#include <stdint.h>

typedef struct at_sql at_sql;

typedef struct at_file_row {
    char *file_id;
    char *domain;
    char *relative_path;
    int32_t flags;
} at_file_row;

typedef struct at_sms_row {
    char *body;
    char *address;
    int64_t apple_date;
    int32_t from_me;
} at_sms_row;

typedef struct at_person_row {
    int64_t rowid;
    char *first;
    char *last;
    char *organization;
    char *phone;
    char *email;
} at_person_row;

int at_sql_open(const char *path, int readonly, at_sql **out, char **err);
void at_sql_close(at_sql *db);
void at_sql_string_free(char *value);

int at_sql_exec(at_sql *db, const char *sql, char **err);
int at_sql_list_files(at_sql *db, at_file_row **out, int32_t *count, char **err);
void at_sql_files_free(at_file_row *rows, int32_t count);
int at_sql_list_sms(at_sql *db, at_sms_row **out, int32_t *count, char **err);
void at_sql_sms_free(at_sms_row *rows, int32_t count);
int at_sql_list_people(at_sql *db, at_person_row **out, int32_t *count, char **err);
void at_sql_people_free(at_person_row *rows, int32_t count);

#endif
