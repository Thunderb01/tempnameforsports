"""
revalue_archive_nil.py — re-value an archived men's season's NIL in TODAY's market
===================================================================================

season_board_archive rows for a season before the budget-tier revamp (2026)
were valued on the legacy flat $3M-cap formula. The Time Machine shows past
players at what they'd be worth now, so this rewrites their NIL columns with
the live compute_nil_valuation() (budget tiers + premium ramp; CLAUDE.md "NIL
budget tiers" / "Premium ramp"), the same way import_historical.py does for
historical_stats (2009-2025):

  - Inputs: that season's Torvik CSV (data/trank_data_<season>.csv), read via
    read_trank_csv(), with each player's STORED archive metrics (sei/ath/ris/
    dds/cdi, what the Time Machine displays) swapped in as NIL inputs where the
    archive row carries a torvik_pid. Metrics themselves are not touched.
  - Tier: the conference that season's CSV lists for the player.
  - Writes, per matched archive row: nil_valuation, open_market_low/high
    (compressed price), nil_rating_value (uncompressed rating value, which
    the frontend uses as the signal that the row is on today's scale),
    nil_ovr_value (the OVR basis) and projected_tier. Nothing else.

Rows with no torvik_pid, or a pid the CSV doesn't have, are left exactly as
they are: without nil_rating_value the frontend keeps rating them on the
legacy $3M scale (ceilingForPlayer in src/lib/nilBudget.js), so their OVR
stays right. The count is printed.

Static archive, one-off: idempotent (re-running writes the same values).
Men's only (torvik_metrics_w.py has no budget tiers).

    python revalue_archive_nil.py --season 2026            # preview, writes nothing
    python revalue_archive_nil.py --season 2026 --write

Needs SUPABASE_URL and SUPABASE_SERVICE_KEY (env, or .env.local if
python-dotenv is installed), and supabase/add_nil_rating_value.sql +
supabase/add_nil_ovr_value.sql run (they add season_board_archive's
nil_rating_value and nil_ovr_value).
"""

import argparse
import csv
import os
import sys
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(HERE, ".env.local"))
except ImportError:
    pass

import pandas as pd

from import_historical import METRIC_KEYS, NIL_KEYS, apply_nil, compute_metrics, nil_fields
from torvik_metrics import read_trank_csv

FIRST_BUDGET_TIER_SEASON = 2027  # mirrors src/lib/nilBudget.js: 2027+ archives are already on today's scale
TABLE = "season_board_archive"


def revalue(archive_rows, df):
    """Pure: archive rows + a Torvik CSV dataframe -> (patches, skipped).

    patches: [{"id", "name", "team", "old", **nil_fields}] for every archive
    row whose torvik_pid is in the CSV. skipped: counts of rows left as-is.
    """
    stored = {}
    for r in archive_rows:
        if r.get("torvik_pid") is not None:
            stored.setdefault(int(r["torvik_pid"]), {k: r.get(k) for k in METRIC_KEYS})

    df = apply_nil(compute_metrics(df), stored)
    pids = pd.to_numeric(df["pid"], errors="coerce")
    by_pid = {int(p): row for p, (_, row) in zip(pids, df.iterrows()) if pd.notna(p)}

    patches, skipped = [], {"no_pid": 0, "pid_not_in_csv": 0}
    for r in archive_rows:
        pid = r.get("torvik_pid")
        if pid is None:
            skipped["no_pid"] += 1
            continue
        row = by_pid.get(int(pid))
        if row is None:
            skipped["pid_not_in_csv"] += 1
            continue
        patches.append({"id": r["id"], "name": r.get("name"), "team": r.get("team"),
                        "old": float(r.get("nil_valuation") or 0), **nil_fields(row)})
    return patches, skipped


def fetch_archive(db, season):
    cols = "id,torvik_pid,name,team,nil_valuation," + ",".join(METRIC_KEYS)
    out, page = [], 1000
    while True:
        res = (db.table(TABLE).select(cols).eq("season_year", season)
               .order("id").range(len(out), len(out) + page - 1).execute())
        out.extend(res.data or [])
        if len(res.data or []) < page:
            return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", type=int, default=2026)
    ap.add_argument("--csv", help="Torvik CSV for the season (default data/trank_data_<season>.csv)")
    ap.add_argument("--write", action="store_true", help="Actually write (default: preview only)")
    ap.add_argument("--out", help="Preview CSV path (default archive_nil_preview_<season>.csv)")
    args = ap.parse_args()

    if args.season >= FIRST_BUDGET_TIER_SEASON:
        sys.exit(f"{args.season} was archived on today's scale already; nothing to re-value.")
    csv_path = args.csv or os.path.join(HERE, "data", f"trank_data_{args.season}.csv")
    if not os.path.exists(csv_path):
        sys.exit(f"{csv_path} not found.")

    url, key = os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_KEY", "")
    if not url or not key:
        sys.exit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY (env or .env.local).")
    from supabase import create_client
    db = create_client(url, key)
    try:
        db.table(TABLE).select("nil_rating_value,nil_ovr_value").limit(1).execute()
    except Exception as e:
        sys.exit(f"{TABLE}.nil_rating_value / nil_ovr_value missing ({e}); run "
                 f"supabase/add_nil_rating_value.sql and supabase/add_nil_ovr_value.sql first.")

    archive = fetch_archive(db, args.season)
    print(f"{len(archive)} {TABLE} rows for {args.season}")
    if not archive:
        return
    patches, skipped = revalue(archive, read_trank_csv(csv_path))
    print(f"re-valuing {len(patches)}; left as-is (stay on the legacy $3M scale): "
          f"{skipped['no_pid']} with no torvik_pid, {skipped['pid_not_in_csv']} whose pid isn't in the CSV")

    out = args.out or f"archive_nil_preview_{args.season}.csv"
    with open(out, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["name", "team", "old_value", "new_price", "rating_value", "ovr_value", "projected_tier"])
        for p in sorted(patches, key=lambda p: -p["nil_rating_value"]):
            w.writerow([p["name"], p["team"], round(p["old"]), p["nil_valuation"], p["nil_rating_value"],
                        p["nil_ovr_value"], p["projected_tier"]])
    print(f"→ preview written to {out}")
    for p in sorted(patches, key=lambda p: -p["nil_rating_value"])[:5]:
        print(f"   {str(p['name']):<24} old ${p['old']:>11,.0f}  price ${p['nil_valuation']:>9,}  "
              f"rating ${p['nil_rating_value']:>9,}")

    if not args.write:
        print("(preview only -- rerun with --write to apply)")
        return

    def write_one(p):
        db.table(TABLE).update({k: p[k] for k in NIL_KEYS}).eq("id", p["id"]).execute()

    with ThreadPoolExecutor(max_workers=8) as ex:
        for i, _ in enumerate(ex.map(write_one, patches), 1):
            if i % 500 == 0:
                print(f"  {i}/{len(patches)}")
    print(f"done: {len(patches)} rows re-valued.")


if __name__ == "__main__":
    main()
