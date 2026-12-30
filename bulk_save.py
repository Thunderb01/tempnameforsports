"""
bulk_save.py: save many row updates in small groups instead of one at a time
===========================================================================
A refresh makes ~25,000 updates. One request each meant waiting for ~25,000
round trips (an hour or more from a cloud session). Saver sends BATCH rows per
request instead, one request after another, never in parallel.

    saver = Saver(db, "players", ("name", "source"))
    saver.update(row_id, {...})     # same meaning as .update({...}).eq("id", row_id)
    finish(saver, other_saver)      # flush, print a summary, exit 1 if a row failed

Same result as single updates, because:
  - Only rows that exist are written. Each group's ids are read first; a missing
    one is skipped and listed (a single update would silently match nothing).
  - Only the fields in the patch change. A group holds rows with the same set of
    fields, so a field one row lacks is never sent as blank.
  - `required` lists the columns the database checks on every group save, before
    it notices the row exists: NOT NULL ones, and players.source, whose default
    fails players_source_check. They're read just before saving and sent back
    unchanged, unless the patch sets them.

If a group fails twice it is saved one row at a time, so one bad row can't hold
back the others. After MAX_FAILED_BATCHES failed groups, the rest of the run
goes one at a time too. To use the one-at-a-time method from the start, pass
--one-by-one to the script (or to run_season_pipeline.py), which sets
SAVE_ONE_BY_ONE=1.

Tests: python test_bulk_save.py
"""

import os
import sys
import time

from db_retry import run_query

BATCH = 100
MAX_FAILED_BATCHES = 3


def one_by_one_requested():
    return os.environ.get("SAVE_ONE_BY_ONE") == "1"


class Saver:
    def __init__(self, db, table, required, one_by_one=None, batch=BATCH):
        self.db, self.table, self.required, self.batch = db, table, required, batch
        self.single = one_by_one_requested() if one_by_one is None else one_by_one
        self.groups, self.pending = {}, set()   # {frozenset(fields): [(id, patch)]}
        self.saved, self.failed_batches = 0, 0
        self.missing, self.failed = [], []      # ids; (id, error)

    def update(self, row_id, patch):
        if not patch:
            return
        if self.single:
            self._save_one(row_id, patch)
            return
        if row_id in self.pending:   # keep the order of two updates to one row
            self.flush()
        key = frozenset(patch)
        self.groups.setdefault(key, []).append((row_id, dict(patch)))
        self.pending.add(row_id)
        if len(self.groups[key]) >= self.batch:
            self._save_group(self.groups.pop(key))

    def flush(self):
        for key in list(self.groups):
            self._save_group(self.groups.pop(key))

    def _save_group(self, rows):
        self.pending -= {row_id for row_id, _ in rows}
        if not self.single:
            for attempt in (1, 2):
                try:
                    self.saved += self._upsert(rows)
                    return
                except Exception as e:
                    print(f"  ! {self.table}: a group of {len(rows)} didn't save ({str(e)[:160]}); "
                          + ("trying it again" if attempt == 1 else "saving it one row at a time"))
                    if attempt == 1:
                        time.sleep(3)
            self.failed_batches += 1
            if self.failed_batches >= MAX_FAILED_BATCHES:
                self.single = True
                print(f"  ⚠ {self.table}: {self.failed_batches} groups failed, so the rest of this run "
                      f"saves one row at a time (slower).")
        for row_id, patch in rows:
            self._save_one(row_id, patch)

    def _upsert(self, rows):
        ids = [row_id for row_id, _ in rows]
        stored = {r["id"]: r for r in run_query(
            self.db.table(self.table).select(", ".join(("id", *self.required))).in_("id", ids)).data}
        payload = [{**stored[row_id], **patch}
                   for row_id, patch in rows if row_id in stored]
        if payload:
            back = run_query(self.db.table(self.table).upsert(payload, on_conflict="id")).data or []
            if {r["id"] for r in back} != {r["id"] for r in payload}:
                raise RuntimeError(f"the database confirmed {len(back)} of {len(payload)} rows")
        self.missing += [i for i in ids if i not in stored]
        return len(payload)

    def _save_one(self, row_id, patch):
        try:
            res = run_query(self.db.table(self.table).update(patch).eq("id", row_id))
        except Exception as e:
            print(f"  ✗ {self.table} {row_id} didn't save: {str(e)[:200]}")
            self.failed.append((row_id, str(e)))
            return
        if res.data:
            self.saved += 1
        else:
            self.missing.append(row_id)


def finish(*savers):
    """Save what's left and report. Exits 1 if any row failed, so the pipeline stops."""
    for s in savers:
        s.flush()
        print(f"  Saved {s.saved} {s.table} rows" + (", one at a time" if s.single else "")
              + (f"; {s.failed_batches} group(s) needed the one-at-a-time backup" if s.failed_batches else ""))
        if s.missing:
            print(f"  ⚠ {len(s.missing)} {s.table} rows no longer exist and were skipped: {s.missing[:10]}")
    failed = [(s.table, row_id) for s in savers for row_id, _ in s.failed]
    if failed:
        sys.exit(f"✗ {len(failed)} rows didn't save even one at a time: {failed[:20]}. "
                 f"Everything else did. Running this step again is safe.")
