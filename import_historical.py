"""
import_historical.py — Retro-compute BTP metrics for past players -> historical_stats
=====================================================================================
Reads Barttorvik advanced-stats CSVs (headerless, one file per season) and writes
BTP metrics (sei/ath/ris/dds/cdi) + box stats to the ISOLATED `historical_stats`
table. Never touches players / player_stats / vw_players.

The metric formulas are REUSED from torvik_metrics.py (no duplication), run in
"use_torvik" mode so everything is computed from the CSV alone — no Supabase
reads needed for the metrics. Metrics are within-season position percentiles, so
each year is self-contained.

CSV source (download once into data/):
    https://barttorvik.com/getadvstats.php?year=<YEAR>&csv=1  ->  data/trank_adv_<YEAR>.csv
These are headerless; they're read through torvik_metrics.read_trank_csv(), like
every other trank CSV read (see CLAUDE.md), never a bare pd.read_csv().

NIL is valued in TODAY's market: the live compute_nil_valuation() as-is
(budget tiers + premium ramp, see CLAUDE.md "NIL budget tiers" / "Premium
ramp"), so the Time Machine shows what a past player would be worth now.
nil_valuation / open_market_* are the compressed price, nil_rating_value the
uncompressed rating value the frontend rates OVR with. The tier comes from the
conference the player actually played in that season (Torvik's `conf`), with
retired codes mapped onto today's code for the same league (P10 -> P12).
Metrics are NOT shrunk the way the live pipeline's are (decision 2026-12-15:
historical metrics stay true within-season percentiles).

Prereq: run supabase/historical.sql first (it adds nil_rating_value and
nil_ovr_value, the OVR basis -- see CLAUDE.md "OVR is rated on a
high-major-equivalent value").

Usage:
    python import_historical.py --year 2012
    python import_historical.py --all                 # loops 2009–2025
    python import_historical.py --year 2015 --dry-run  # compute, print, no write
    python import_historical.py --all --nil-only      # re-value NIL only; metrics untouched

--nil-only rewrites just the NIL columns of rows already in historical_stats,
and feeds the NIL formula the metrics STORED on those rows (what the Time
Machine shows), so a metric formula that changed since the original import
can't shift the displayed metrics or disagree with the NIL built on them.

Env:
    SUPABASE_URL          https://xxxx.supabase.co
    SUPABASE_SERVICE_KEY  service-role key (bypasses RLS)
"""

import argparse
import os
import sys
import threading
from concurrent.futures import ThreadPoolExecutor

try:
    import pandas as pd
except ImportError:
    sys.exit("Run: pip install pandas")

try:
    from supabase import create_client
except ImportError:
    sys.exit("Run: pip install supabase")

from db_retry import run_when_free
# Reuse the exact metric formulas + helpers from the live pipeline.
from torvik_metrics import (
    compute_cdi, compute_dds, compute_sei, compute_ath, compute_ris,
    compute_nil_valuation, normalise_pos, read_trank_csv,
)

SUPABASE_URL         = os.environ.get("SUPABASE_URL", "")
SUPABASE_SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_KEY", "")

FIRST_YEAR, LAST_YEAR = 2009, 2025
BATCH = 1000   # rows per upsert request

# One Supabase client per worker thread (httpx clients aren't safe to share).
_local = threading.local()
def _client():
    if not hasattr(_local, "sb"):
        _local.sb = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)
    return _local.sb

def _upsert_chunk(chunk):
    run_when_free(lambda: _client().table("historical_stats").upsert(chunk, on_conflict="torvik_pid,year"))
    return len(chunk)

# Conference codes Barttorvik used for a league that has since been renamed.
# NIL tiers (data/nil_budget_tiers.json) only know today's codes, so a retired
# code would silently fall to the default (Low Major) tier. Only applied to the
# copy of `conf` the NIL formula reads; the stored `conf` keeps Torvik's code.
# Checked against every data/trank_adv_*.csv (2009-2025) and trank_data_2026:
# P10 is the only retired code for a league the tier map lists (GWC, ind/Ind
# are genuinely unlisted, so Low Major is right for them).
RETIRED_CONF_CODES = {"P10": "P12"}   # Pac-10 -> Pac-12 (renamed 2011-12)

METRIC_KEYS = ("sei", "ath", "ris", "dds", "cdi")
NIL_KEYS = ("nil_valuation", "open_market_low", "open_market_high",
            "projected_tier", "nil_rating_value", "nil_ovr_value")


def prep(df):
    """Add the derived columns the compute_* functions expect."""
    df["pos_bucket"] = df["role"].apply(normalise_pos)
    # compute_cdi references these Supabase-join columns; absent here -> NaN so it
    # falls back to the CSV's ast/tov. Create them so it doesn't KeyError.
    for c in ("sb_tot_ast", "sb_tot_mp", "sb_tot_tov"):
        df[c] = float("nan")
    # sb_height powers the NIL size/versatility score (else it defaults to 0.5).
    df["sb_height"] = df["ht"]
    return df


def text(v):
    """Stripped string, or None for blank/NaN (read_trank_csv leaves NaN in empty text cells)."""
    if v is None or (isinstance(v, float) and pd.isna(v)) or v is pd.NA:
        return None
    v = str(v).strip()
    return v or None


def num(v):
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if pd.isna(f) else f


def compute_metrics(df):
    df = prep(df)
    df["_cdi"] = compute_cdi(df)
    df["_dds"] = compute_dds(df, use_torvik=True)
    df["_sei"] = compute_sei(df, use_torvik=True)
    df["_ath"] = compute_ath(df, use_torvik=True)
    df["_ris"] = compute_ris(df, use_torvik=True)
    return df


def apply_nil(df, stored_metrics=None):
    """Value every row with the LIVE NIL formula (today's market).

    stored_metrics: optional {torvik_pid: {sei, ath, ris, dds, cdi}} -- metrics
    already on file for this season. Where present they replace the freshly
    computed ones as NIL inputs, so the price matches the metrics on display.
    """
    if stored_metrics:
        pids = pd.to_numeric(df["pid"], errors="coerce")
        for k in METRIC_KEYS:
            stored = pids.map(lambda p: (stored_metrics.get(int(p)) or {}).get(k) if pd.notna(p) else None)
            stored = pd.to_numeric(stored, errors="coerce")
            df[f"_{k}"] = stored.where(stored.notna(), df[f"_{k}"])

    nil_df = df.copy()
    nil_df["conf"] = nil_df["conf"].replace(RETIRED_CONF_CODES)
    # Same reference pool the live pipeline passes (torvik_metrics.main):
    # NIL's internal sub-score percentiles rank against Min_per >= 20 only,
    # so low-minutes players can't distort anyone's score. The five BTP
    # metrics fed in are NOT shrunk (historical metrics stay as they are).
    qualified = df["Min_per"] >= 20
    # (price, low, high, tier, W, cap_share, rating_value, ovr_value) -- update
    # here if compute_nil_valuation's return grows again.
    (df["_nil"], df["_mlow"], df["_mhigh"], df["_ptier"],
     _w, _cap_share, df["_nil_rating"], df["_nil_ovr"]) = compute_nil_valuation(nil_df, reference_mask=qualified)
    return df


def nil_fields(r):
    """The NIL columns for one row, as written to historical_stats / season_board_archive."""
    return {
        "nil_valuation":    round(num(r.get("_nil"))   or 0),
        "open_market_low":  round(num(r.get("_mlow"))  or 0),
        "open_market_high": round(num(r.get("_mhigh")) or 0),
        "projected_tier":   r.get("_ptier") or None,
        "nil_rating_value": round(num(r.get("_nil_rating")) or 0),
        "nil_ovr_value":    round(num(r.get("_nil_ovr")) or 0),
    }


def build_rows(df, year, stored_metrics=None):
    df = apply_nil(compute_metrics(df), stored_metrics)

    rows = []
    for _, r in df.iterrows():
        pid = r.get("pid")
        try:
            pid = int(pid)
        except (TypeError, ValueError):
            continue  # need a stable Barttorvik pid to dedupe seasons
        name = text(r.get("player_name"))
        if not name:
            continue

        tp = num(r.get("TP_per"))  # decimal (0.349) -> store as 0–100
        rows.append({
            "torvik_pid":  pid,
            "year":        int(year),
            "name":        name,
            "team":        text(r.get("team")),
            "conf":        text(r.get("conf")),
            "pos":         r.get("pos_bucket") or None,
            "class_yr":    text(r.get("yr")),
            "height":      text(r.get("ht")),
            "hometown":    text(r.get("type")),
            "ppg":         num(r.get("pts")),
            "rpg":         num(r.get("treb")),
            "apg":         num(r.get("ast")),
            "3p_pct":      (round(tp * 100, 1) if tp is not None else None),
            "sei":         num(r.get("_sei")),
            "ath":         num(r.get("_ath")),
            "ris":         num(r.get("_ris")),
            "dds":         num(r.get("_dds")),
            "cdi":         num(r.get("_cdi")),
            **nil_fields(r),
            "torvik_usg":     num(r.get("usg")),
            "torvik_ts":      num(r.get("TS_per")),
            "torvik_efg":     num(r.get("eFG")),
            "torvik_ortg":    num(r.get("ORtg")),
            "torvik_bpm":     num(r.get("bpm")),
            "torvik_ast_pct": num(r.get("AST_per")),
            "torvik_to_pct":  num(r.get("TO_per")),
            "torvik_blk_pct": num(r.get("blk_per")),
            "torvik_stl_pct": num(r.get("stl_per")),
            "torvik_orb_pct": num(r.get("ORB_per")),
            "torvik_drb_pct": num(r.get("DRB_per")),
            "torvik_min_pct": num(r.get("Min_per")),
            "torvik_gp":      (int(r["GP"]) if num(r.get("GP")) is not None else None),
        })
    return rows


def fetch_stored_metrics(year):
    """{torvik_pid: {sei, ath, ris, dds, cdi}} for every historical_stats row of this season."""
    # Offset by rows fetched, not len(out): rows without a torvik_pid never
    # land in `out`, so len(out) would lag and re-read (or loop on) a page.
    out, page, offset = {}, 1000, 0
    while True:
        # (name, id) is indexed within a year; ordering by id alone scans every season.
        res = run_when_free(lambda: _client().table("historical_stats")
                            .select("torvik_pid," + ",".join(METRIC_KEYS))
                            .eq("year", year).order("name").order("id").range(offset, offset + page - 1))
        offset += len(res.data or [])
        for r in res.data or []:
            if r.get("torvik_pid") is not None:
                out[int(r["torvik_pid"])] = r
        if len(res.data or []) < page:
            return out


def require_nil_rating_column():
    """Writing today's prices without their rating / OVR values would put every
    OVR on the wrong scale (the frontend only switches a row to today's scale
    when it carries nil_rating_value), so refuse instead of writing half the data."""
    try:
        _client().table("historical_stats").select("nil_rating_value,nil_ovr_value").limit(1).execute()
    except Exception as e:
        sys.exit(f"historical_stats.nil_rating_value / nil_ovr_value missing ({e}). "
                 f"Run supabase/historical.sql in the Supabase SQL Editor first.")


def print_nil_summary(rows):
    """Per-tier spread of the new values, so a dry run shows the scale at a glance."""
    priced = sorted((r for r in rows if r["nil_rating_value"] > 0), key=lambda r: -r["nil_rating_value"])
    if not priced:
        print("    (no player has a NIL value)")
        return
    top = priced[0]
    print(f"    NIL: {len(priced)} valued; top {top['name']} ({top['team']}, {top['conf']}): "
          f"price ${top['nil_valuation']:,}, rating ${top['nil_rating_value']:,}")
    for r in priced[:5]:
        print(f"      {r['name']:<24} {str(r['conf']):<5} price ${r['nil_valuation']:>9,}  "
              f"rating ${r['nil_rating_value']:>9,}  ovr ${r['nil_ovr_value']:>9,}  {r['projected_tier']}")


def process_year(year, csv_path, dry_run, workers, nil_only=False):
    if not os.path.exists(csv_path):
        print(f"  x {year}: {csv_path} not found — skipping.")
        return
    df = read_trank_csv(csv_path)

    stored = None
    if nil_only:
        if SUPABASE_URL and SUPABASE_SERVICE_KEY:
            stored = fetch_stored_metrics(year)
            print(f"  {year}: {len(stored)} rows already in historical_stats")
        elif dry_run:
            print(f"  {year}: no Supabase credentials -- previewing NIL from freshly computed metrics")
        if not dry_run and not stored:
            print(f"  x {year}: no historical_stats rows to re-value -- run without --nil-only first.")
            return

    rows = build_rows(df, year, stored)
    if nil_only and stored:
        # Only rows already on file; never insert a metrics-less row.
        rows = [{"torvik_pid": r["torvik_pid"], "year": r["year"], "name": r["name"],
                 **{k: r[k] for k in NIL_KEYS}}
                for r in rows if r["torvik_pid"] in stored]
    print(f"  {year}: {len(rows)} players -> historical_stats{' (NIL columns only)' if nil_only else ''}")

    if dry_run:
        if not nil_only:
            for r in rows[:8]:
                print(f"    {r['name']:<24} {str(r['team']):<18} {r['pos']:<7} "
                      f"SEI {r['sei']:>3} ATH {r['ath']:>3} RIS {r['ris']:>3} DDS {r['dds']:>3} CDI {r['cdi']:>3}")
            if len(rows) > 8:
                print(f"    ... and {len(rows) - 8} more")
        print_nil_summary([{**r, "team": r.get("team"), "conf": r.get("conf")} for r in rows])
        return

    chunks = [rows[i:i + BATCH] for i in range(0, len(rows), BATCH)]
    written = 0
    # Fire batches concurrently — the bottleneck is HTTP round-trips, not the DB.
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for n in ex.map(_upsert_chunk, chunks):
            written += n
            print(f"    {written}/{len(rows)} written...", end="\r")
    print(f"\n  OK: {year} done ({written} rows).")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--year", type=int, help="Single season to import.")
    p.add_argument("--all",  action="store_true", help=f"Loop {FIRST_YEAR}–{LAST_YEAR}.")
    p.add_argument("--csv",  help="Override CSV path (default data/trank_adv_<year>.csv).")
    p.add_argument("--dry-run", action="store_true", help="Compute + print, no writes.")
    p.add_argument("--nil-only", action="store_true",
                   help="Re-value NIL on rows already in historical_stats; metrics untouched.")
    p.add_argument("--workers", type=int, default=8, help="Concurrent upload workers (default 8).")
    args = p.parse_args()

    if not args.year and not args.all:
        sys.exit("Pass --year <YYYY> or --all.")

    if not args.dry_run and (not SUPABASE_URL or not SUPABASE_SERVICE_KEY):
        sys.exit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY (or use --dry-run).")
    if not args.dry_run:
        require_nil_rating_column()

    years = range(FIRST_YEAR, LAST_YEAR + 1) if args.all else [args.year]
    print(f"Importing {len(list(years))} season(s){' [DRY-RUN]' if args.dry_run else ''}...")
    for y in years:
        path = args.csv if (args.csv and args.year) else f"data/trank_adv_{y}.csv"
        process_year(y, path, args.dry_run, args.workers, nil_only=args.nil_only)


if __name__ == "__main__":
    main()
