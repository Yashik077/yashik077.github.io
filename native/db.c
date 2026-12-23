/* Browser entry points for simple-sqlite.
 *
 * Everything in src/ is compiled exactly as it is in the repository. The only
 * file left out is main.c, because its loop waits on stdin; db_exec() below is
 * the body of that loop, run once per call. */
#include <stdio.h>
#include <string.h>
#include "db.h"
#include "pager.h"
#include "btree.h"
#include "parser.h"
#include "vm.h"

#define EXPORT(name) __attribute__((export_name(name)))

static Database db;
static char line[1024];

EXPORT("db_line") char *db_line(void) { return line; }

EXPORT("db_open") int db_open(void) {
    memset(&db, 0, sizeof db);
    db.pager = pager_open("/guests.db");
    if (!db.pager) return 1;
    if (db.pager->num_pages == 0) {
        schema_save(db.pager, db.names, db.roots, 0);
        db.pager->num_pages = 1;
    } else {
        db.num_tables = schema_load(db.pager, db.names, db.roots);
    }
    return 0;
}

EXPORT("db_exec") void db_exec(void) {
    if (strncmp(line, ".tables", 7) == 0) {
        for (int i = 0; i < db.num_tables; i++) printf("%s ", db.names[i]);
        printf("\n");
    } else if (strncmp(line, ".schema", 7) == 0) {
        for (int i = 0; i < db.num_tables; i++)
            printf("CREATE TABLE %s (id INTEGER PRIMARY KEY, username TEXT, email TEXT); -- root %u\n",
                   db.names[i], db.roots[i]);
    } else if (strncmp(line, ".btree", 6) == 0) {
        for (int i = 0; i < db.num_tables; i++) {
            printf("table %s:\n", db.names[i]);
            btree_print(db.pager, db.roots[i], 0);
        }
    } else if (line[0] == '.') {
        printf("unknown dot-command. try .btree .schema .tables\n");
    } else {
        Token toks[MAX_TOKENS];
        Statement s;
        Program prog;
        int n = tokenize(line, toks, MAX_TOKENS);
        if (n < 0 || parse_statement(toks, n, &s) != 0)
            printf("error: %s\n", db_strerror(DB_PARSE_ERROR));
        else if (compile_statement(&s, &prog) != 0)
            printf("error: compile failed\n");
        else
            vm_execute(&prog, &db);
    }
    fflush(stdout);
}

/* Read-only windows onto the engine's own memory, for drawing. */
EXPORT("db_pages") int db_pages(void) { return (int)db.pager->num_pages; }
EXPORT("db_page") void *db_page(int n) { return pager_get_page(db.pager, (uint32_t)n); }
EXPORT("db_root") int db_root(int t) { return t < db.num_tables ? (int)db.roots[t] : -1; }
EXPORT("db_leaf_for") int db_leaf_for(int t, int key) {
    return t < db.num_tables ? (int)btree_find_leaf(db.pager, db.roots[t], (uint32_t)key) : -1;
}
