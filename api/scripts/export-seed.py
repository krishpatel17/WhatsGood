#!/usr/bin/env python3
# Local only: re-exports data/charlottesville/seed.sql from the local D1 sqlite file as
# `INSERT OR IGNORE INTO <table> VALUES(...)` rows. Strings are written as plain SQL literals
# (quotes doubled, newlines kept), never unistr(), which D1 rejects.
#   python3 -I scripts/export-seed.py <local-d1.sqlite> ../data/charlottesville/seed.sql
import sqlite3
import sys

TABLES = ["restaurants", "menus", "dishes", "reviews", "mentions"]


def literal(v):
    if v is None:
        return "NULL"
    if isinstance(v, (int, float)):
        return repr(v)
    if isinstance(v, bytes):
        return "X'" + v.hex() + "'"
    return "'" + str(v).replace("'", "''") + "'"


def main(db_path, out_path):
    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    with open(out_path, "w", encoding="utf-8", newline="\n") as out:
        out.write("PRAGMA foreign_keys=OFF;\n")
        for table in TABLES:
            for row in db.execute(f"SELECT * FROM {table} ORDER BY rowid"):
                out.write(f"INSERT OR IGNORE INTO {table} VALUES(" + ",".join(literal(v) for v in row) + ");\n")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
