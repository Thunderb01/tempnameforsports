"""Tests for db_retry.run_query's retry rules. Run: python test_db_retry.py"""
import httpx

import db_retry
from db_retry import run_query

db_retry.time.sleep = lambda s: None  # no backoff waits in tests


class FakeQuery:
    """A query builder whose .execute() raises the given errors in order, then succeeds."""
    def __init__(self, method, errors):
        self.request = type("Req", (), {"http_method": method})()
        self.errors = list(errors)
        self.calls = 0

    def execute(self):
        self.calls += 1
        if self.errors:
            raise self.errors.pop(0)
        return "ok"


def read_error():
    return httpx.ReadError("[Errno 104] Connection reset by peer")


fails = 0


def check(desc, ok):
    global fails
    fails += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {desc}")


def outcome(query, attempts=5):
    try:
        return run_query(query, attempts=attempts)
    except Exception as e:
        return type(e).__name__


q = FakeQuery("PATCH", [read_error()])
check("update: ReadError once is retried and succeeds",
      outcome(q) == "ok" and q.calls == 2)

q = FakeQuery("PATCH", [httpx.WriteError("broken pipe"), read_error()])
check("update: other NetworkErrors retried too",
      outcome(q) == "ok" and q.calls == 3)

q = FakeQuery("PATCH", [read_error()] * 5)
check("update: gives up after `attempts` tries and re-raises",
      outcome(q) == "ReadError" and q.calls == 5)

q = FakeQuery("PATCH", [httpx.ReadTimeout("slow")])
check("update: ReadTimeout is not retried",
      outcome(q) == "ReadTimeout" and q.calls == 1)

q = FakeQuery("POST", [read_error()])
check("insert: ReadError is NOT retried (could duplicate a row)",
      outcome(q) == "ReadError" and q.calls == 1)

q = FakeQuery("DELETE", [read_error()])
check("delete: ReadError is NOT retried",
      outcome(q) == "ReadError" and q.calls == 1)

q = FakeQuery("POST", [httpx.RemoteProtocolError("GOAWAY")])
check("insert: GOAWAY (never processed) is still retried",
      outcome(q) == "ok" and q.calls == 2)

q = FakeQuery(None, [read_error()])
check("unknown method: ReadError is NOT retried",
      outcome(q) == "ReadError" and q.calls == 1)

# The real postgrest builders expose the method where run_query looks for it.
try:
    from postgrest import SyncPostgrestClient
except ImportError:
    print("SKIP  postgrest not installed: real-builder method check")
else:
    t = SyncPostgrestClient("http://localhost").table("t")
    check("real builders: update is PATCH, insert/upsert are POST",
          db_retry._http_method(t.update({"a": 1}).eq("id", 1)) == "PATCH"
          and db_retry._http_method(t.insert({"a": 1})) == "POST"
          and db_retry._http_method(t.upsert({"a": 1})) == "POST")

print(f"\n{'All passed' if not fails else f'{fails} FAILED'}")
raise SystemExit(1 if fails else 0)
