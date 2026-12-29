"""
Retry wrapper for Supabase/PostgREST queries.

Why: supabase-py sends every request over one long-lived HTTP/2 connection,
and Supabase's gateway closes a connection after ~10,000 requests (an HTTP/2
GOAWAY with error_code 0, last_stream_id 19999). Long pipeline runs also see
plain resets (`httpx.ReadError: [Errno 104] Connection reset by peer`) every
few thousand requests. postgrest's own retry loop (`send_with_retry`) only
retries GET/HEAD, so a long write-heavy run (torvik_metrics.py makes 2-3
requests per player) crashes partway through and leaves the board
half-updated. Two December 2026 runs of run_season_pipeline.py died exactly
this way.

The connection pool drops the dead connection on its own, so simply
re-executing the same query builder opens a fresh connection and succeeds.

What gets retried depends on the HTTP method of the query:

- Every method: errors where the request is known (or near-certain) not to
  have reached the server: a GOAWAY'd/terminated connection, or one that
  never got established (RETRYABLE).
- Updates (PATCH) only: also any httpx.NetworkError, including ReadError.
  The request may already have been applied when the response was lost, but
  every .update() in the pipeline sets fixed values on rows picked by id, so
  sending it a second time leaves the row exactly as one send would.
  Don't route a non-idempotent update through here (e.g. one whose filter
  depends on the value it writes, or a future increment-style RPC).
- Inserts/upserts (POST) and deletes: NOT retried on read errors. If the
  insert landed and only the response was lost, re-sending it would create
  a duplicate row (or fail on a unique constraint). Reads (GET) are already
  retried on network errors by postgrest itself.

Read timeouts (httpx.ReadTimeout) are not retried for any method: a slow
server is a different problem from a dropped connection.

Usage:
    from db_retry import run_query
    res = run_query(db.table("players").select("id").range(0, 999))
"""

import time

import httpx

# Safe to retry for any method: the request never got processed.
RETRYABLE = (
    httpx.RemoteProtocolError,
    httpx.ConnectError,
    httpx.ConnectTimeout,
)

# Additionally retried for idempotent methods (see module docstring).
# NetworkError covers ReadError, WriteError, CloseError and ConnectError.
RETRYABLE_IDEMPOTENT = RETRYABLE + (httpx.NetworkError,)

IDEMPOTENT_METHODS = {"PATCH"}


def _http_method(query):
    """The query builder's HTTP method ("GET", "PATCH", "POST", ...), or None."""
    request = getattr(query, "request", None)
    method = getattr(request, "http_method", None)
    return method.upper() if isinstance(method, str) else None


def run_query(query, attempts: int = 5, base_delay: float = 0.5):
    """Call query.execute(), retrying transient connection errors with backoff.

    Updates (PATCH) are also retried on read errors; inserts are not.
    """
    retryable = (RETRYABLE_IDEMPOTENT
                 if _http_method(query) in IDEMPOTENT_METHODS
                 else RETRYABLE)
    for attempt in range(1, attempts + 1):
        try:
            return query.execute()
        except retryable as e:
            if attempt == attempts:
                raise
            delay = base_delay * (2 ** (attempt - 1))
            print(f"  ! Supabase connection dropped ({type(e).__name__}); "
                  f"retrying in {delay:.1f}s (attempt {attempt + 1}/{attempts})")
            time.sleep(delay)


def run_when_free(make_query, attempts: int = 8, base_delay: float = 5):
    """run_query, plus a wait and retry when the database is overloaded (57014 =
    statement timeout, which rolls the statement back). Takes a function that
    builds the query. Only for reads and for writes that are safe to repeat."""
    from postgrest.exceptions import APIError
    for attempt in range(1, attempts + 1):
        try:
            return run_query(make_query())
        except (APIError, httpx.TimeoutException) as e:
            if getattr(e, "code", "57014") != "57014" or attempt == attempts:
                raise
            print(f"    database busy, retrying in {base_delay * attempt:g}s")
            time.sleep(base_delay * attempt)
