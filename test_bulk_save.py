"""Tests for bulk_save.py and repo_guard.py. Run: python test_bulk_save.py"""
import copy
import os
import subprocess
import tempfile

import bulk_save
import repo_guard
from bulk_save import Saver, finish

bulk_save.time.sleep = lambda s: None

fails = 0


def check(desc, ok):
    global fails
    fails += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {desc}")


class FakeDB:
    """One table in memory with Postgres's upsert rules: every row in a group must
    carry the required columns, and a field missing from one row is sent as null."""
    def __init__(self, rows, required, bad_ids=(), broken_groups=0):
        self.rows = {r["id"]: dict(r) for r in rows}
        self.required, self.bad, self.broken = required, set(bad_ids), broken_groups
        self.log = []

    def table(self, _name):
        return FakeQuery(self)


class FakeQuery:
    def __init__(self, db):
        self.db, self.request = db, type("R", (), {"http_method": "X"})()

    def select(self, _c): self.op = "select"; return self
    def update(self, patch): self.op, self.patch = "update", patch; return self
    def upsert(self, rows, on_conflict): self.op, self.payload = "upsert", rows; return self
    def eq(self, _c, v): self.ids = [v]; return self
    def in_(self, _c, v): self.ids = list(v); return self

    def execute(self):
        db = self.db
        db.log.append(self.op)
        out = []
        if self.op == "select":
            out = [dict(db.rows[i]) for i in self.ids if i in db.rows]
        elif self.op == "update":
            if set(self.ids) & db.bad:
                raise ValueError("bad value")
            for i in self.ids:
                if i in db.rows:
                    db.rows[i].update(self.patch)
                    out.append(dict(db.rows[i]))
        else:
            ids = [r["id"] for r in self.payload]
            if db.broken:
                db.broken -= 1
                raise ValueError("statement timeout")
            if set(ids) & db.bad:
                raise ValueError("bad value")
            assert len(ids) == len(set(ids)), "same row twice in a group"
            fields = set().union(*self.payload)
            for r in self.payload:
                assert all(r.get(c) is not None for c in db.required), "required column missing"
                db.rows.setdefault(r["id"], {}).update({f: r.get(f) for f in fields})
                out.append(dict(db.rows[r["id"]]))
        return type("Res", (), {"data": out})()


REQUIRED = ("name", "source")
ROWS = [{"id": i, "name": f"P{i}", "source": "program", "a": 0, "b": "old", "c": "keep"} for i in range(1000)]
PATCHES = [(i, {"a": i, **({"b": "new"} if i % 3 else {}), **({"name": f"N{i}"} if i % 50 == 0 else {})})
           for i in range(1000)] + [(5, {"a": -1}), (7, {"b": None})]


def run(one_by_one, **kw):
    db = FakeDB(ROWS, REQUIRED, **kw)
    s = Saver(db, "players", REQUIRED, one_by_one=one_by_one)
    for i, p in PATCHES:
        s.update(i, p)
    s.flush()
    return db, s


slow, _ = run(True)
fast, s = run(False)
check("groups give exactly the same rows as one at a time", fast.rows == slow.rows)
check("a field one row lacks is left alone, not blanked", fast.rows[3]["b"] == "old" and fast.rows[3]["c"] == "keep")
check("a deliberate blank is still written", fast.rows[7]["b"] is None)
check("two updates to one row keep their order", fast.rows[5]["a"] == -1)
check("far fewer requests", len(fast.log) < len(slow.log) / 20)
check("every update is counted", s.saved == len(PATCHES) and not s.failed)

db, s = run(False, bad_ids=[42])
good = {k: v for k, v in slow.rows.items() if k != 42}
check("one bad row: only that row fails", [i for i, _ in s.failed] == [42]
      and {k: v for k, v in db.rows.items() if k != 42} == good and db.rows[42] == ROWS[42])
check("one bad row: the rest still go in groups", not s.single and s.failed_batches == 1)
try:
    finish(s)
    check("a failed row stops the pipeline", False)
except SystemExit as e:
    check("a failed row stops the pipeline", "42" in str(e))

db, s = run(False, broken_groups=1)
check("one timeout: the group is tried again, no backup needed", db.rows == slow.rows and s.failed_batches == 0)
db, s = run(False, broken_groups=10 ** 6)
check("groups never work: switches to one at a time, same rows",
      db.rows == slow.rows and s.single and s.failed_batches == 3)

db = FakeDB(copy.deepcopy(ROWS[:3]), REQUIRED)
s = Saver(db, "players", REQUIRED, one_by_one=False)
for i in (0, 1, 999):
    s.update(i, {"a": 9})
s.flush()
check("a deleted row is skipped, never re-created", 999 not in db.rows and s.missing == [999] and s.saved == 2)

os.environ["SAVE_ONE_BY_ONE"] = "1"
check("SAVE_ONE_BY_ONE turns groups off", Saver(None, "players", REQUIRED).single)
del os.environ["SAVE_ONE_BY_ONE"]
check("groups are the default", not Saver(None, "players", REQUIRED).single)

# ── repo_guard ────────────────────────────────────────────────────────────────
os.environ.pop("ALLOW_OUTDATED_CODE", None)


def git(cwd, *a):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *a],
                   cwd=cwd, check=True, capture_output=True)


def commit(cwd, name, text):
    with open(os.path.join(cwd, name), "w") as f:
        f.write(text)
    git(cwd, "add", "-A")
    git(cwd, "commit", "-m", f"change {name}")


def stopped(cwd):
    try:
        repo_guard.stop_if_outdated(cwd)
        return False
    except SystemExit:
        return True


with tempfile.TemporaryDirectory() as tmp:
    main, copy_ = os.path.join(tmp, "main"), os.path.join(tmp, "copy")
    os.mkdir(main)
    git(main, "init", "-b", "main")
    commit(main, "torvik_metrics.py", "v1")
    git(tmp, "clone", main, copy_)
    check("an up-to-date copy runs", not stopped(copy_))
    commit(copy_, "torvik_metrics.py", "local work")
    check("a copy ahead of main runs", not stopped(copy_))
    commit(main, "page.jsx", "site")
    check("newer site-only code doesn't block a run", not stopped(copy_))
    commit(main, "metrics2.py", "v2")
    check("newer pipeline code stops the run", stopped(copy_))
    os.environ["ALLOW_OUTDATED_CODE"] = "1"
    check("--allow-outdated overrides it", not stopped(copy_))
    del os.environ["ALLOW_OUTDATED_CODE"]
    git(copy_, "remote", "set-url", "origin", os.path.join(tmp, "gone"))
    check("no connection to GitHub: warns and runs", not stopped(copy_))

raise SystemExit(f"\n{fails} failed" if fails else 0)
