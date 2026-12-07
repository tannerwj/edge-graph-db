"""Compare fixed-page query plans on consecutive changed IDs (SQLite VM instructions)."""
import hashlib
import json
import sqlite3
import time

SIZE = 32768
LIMIT = 512
ORIGINAL = """SELECT l.id,l.properties,0 AS saved FROM live l WHERE l.id>? AND NOT EXISTS
(SELECT 1 FROM saved s WHERE s.id=l.id) UNION ALL SELECT id,properties,1 FROM saved
WHERE id>? AND properties IS NOT NULL ORDER BY id LIMIT ?"""
MERGE = """SELECT id,properties,0 AS saved FROM live WHERE id>? UNION ALL
SELECT id,properties,1 AS saved FROM saved WHERE id>? ORDER BY id LIMIT ?"""


def scan(db, merge):
    steps = 0
    def progress():
        nonlocal steps
        steps += 100
        return 0
    db.set_progress_handler(progress, 100)
    start = time.perf_counter()
    digest = hashlib.sha256()
    after = ""
    pages = count = 0
    while True:
        rows = db.execute(MERGE if merge else ORIGINAL,
                          (after, after, LIMIT + (2 if merge else 1))).fetchall()
        pages += 1
        i = 0
        while i < min(LIMIT, len(rows)):
            item = rows[i]
            i += 1
            if merge and i < len(rows) and rows[i][0] == item[0]:
                if rows[i][2]:
                    item = rows[i]
                i += 1
            if item[1] is not None:
                digest.update((item[0] + item[1]).encode())
                count += 1
        if i == len(rows):
            break
        after = rows[i-1][0]
    db.set_progress_handler(None, 0)
    return dict(stepsApprox=steps, ms=round(1000*(time.perf_counter()-start),2),
                pages=pages, records=count, sha256=digest.hexdigest())


def trial(n, absence=False):
    db = sqlite3.connect(":memory:")
    db.executescript("CREATE TABLE live(id TEXT PRIMARY KEY,properties TEXT);"
                     "CREATE TABLE saved(id TEXT PRIMARY KEY,properties TEXT) WITHOUT ROWID;")
    db.executemany("INSERT INTO live VALUES(?,?)", ((f"k{i:05}", "new") for i in range(SIZE)))
    db.executemany("INSERT INTO saved VALUES(?,?)",
                   ((f"k{i:05}", None if absence else "old") for i in range(n)))
    original = scan(db, False)
    merge = scan(db, True)
    assert original["sha256"] == merge["sha256"]
    assert original["records"] == merge["records"] == SIZE - (n if absence else 0)
    db.close()
    return dict(changed=n, absentAtStart=absence, original=original, merge=merge)


print(json.dumps(dict(sqlite=sqlite3.sqlite_version,live=SIZE,limit=LIMIT,
                      trials=[trial(0),trial(2048),trial(SIZE),trial(SIZE,True)])))
