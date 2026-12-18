"""
compute_eligibility_remaining.py — players.eligibility_remaining from Torvik history
====================================================================================

Every player gets 5 seasons. We can only count a player's seasons when our data
starts at their freshman year, so this is filled ONLY for players whose first
season in the Torvik CSVs (2009-present) lists them as "Fr". Anyone whose first
season in our data is So/Jr/Sr (JUCO, non-D1, international arrivals) is left
NULL = unknown.

Rules (decided 2026-12-18, by request):
  - A season counts as used if the player appears in that season's Torvik CSV,
    however few games (no redshirt exemption for <= 4 games).
  - A season missing from the data (redshirt, injury, a year away) does NOT
    count — seasons actually played, not seasons elapsed.
  - The current season always counts as used, even if the player hasn't
    appeared in its CSV yet. So the value is "seasons left after this one":
    a current freshman = 4.
  - Over 5 (COVID year, medical waivers) -> 0, not negative.

Sources: the same Torvik CSVs the database was built from, read through
read_trank_csv() (CLAUDE.md: never a bare pd.read_csv on a trank CSV):
  - 2009-2025: data/trank_adv_<year>.csv (what import_historical.py loads into
    historical_stats)
  - 2026+:     data/trank_data_<year>.csv (2026 is what season_board_archive was
    built from; the current season is the live board's CSV)
Players are matched to `players` rows by torvik_pid ONLY, never by name
(CLAUDE.md pid-only policy). Rows without a torvik_pid are not touched.

Writes only players.eligibility_remaining (supabase/add_eligibility_remaining.sql).
It never touches eligibility_years, which the roster builder uses to decide who
is graduating. Men's only. Values go stale each season: re-run after the new
season's CSV is in.

    python compute_eligibility_remaining.py --year 2027                 # preview, writes nothing
    python compute_eligibility_remaining.py --year 2027 --report out.csv
    python compute_eligibility_remaining.py --year 2027 --write

--write needs SUPABASE_URL and SUPABASE_SERVICE_KEY (env, or .env.local if
python-dotenv is installed).
"""

import argparse
import csv
import os
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(HERE, ".env.local"))
except ImportError:
    pass

import pandas as pd

from torvik_metrics import read_trank_csv

FIRST_DATA_SEASON = 2009
FIRST_TRANK_DATA_SEASON = 2026   # 2026+ seasons live in trank_data_*, earlier ones in trank_adv_*
TOTAL_SEASONS = 5
COLUMN = "eligibility_remaining"


def csv_path_for(season):
    """The CSV each season's database rows were built from (falls back to the other name)."""
    primary = f"trank_data_{season}.csv" if season >= FIRST_TRANK_DATA_SEASON else f"trank_adv_{season}.csv"
    fallback = f"trank_adv_{season}.csv" if season >= FIRST_TRANK_DATA_SEASON else f"trank_data_{season}.csv"
    for name in (primary, fallback):
        path = os.path.join(HERE, "data", name)
        if os.path.exists(path):
            return path
    return None


def load_appearances(current_season):
    """[(pid, season, class_label)] for every row of every season's CSV up to current_season."""
    rows, missing = [], []
    for season in range(FIRST_DATA_SEASON, current_season + 1):
        path = csv_path_for(season)
        if path is None:
            missing.append(season)
            continue
        df = read_trank_csv(path)
        pids = pd.to_numeric(df["pid"], errors="coerce")
        for pid, yr in zip(pids, df["yr"]):
            if pd.notna(pid):
                rows.append((int(pid), season, str(yr).strip() if pd.notna(yr) else ""))
    return rows, missing


def compute_remaining(appearances, current_season):
    """Pure: [(pid, season, class_label)] -> {pid: {"remaining", "first_season", "seasons_used"}}.

    Only pids whose earliest season lists them as "Fr" are returned. Seasons
    after current_season are ignored.
    """
    by_pid = {}
    for pid, season, cls in appearances:
        if season > current_season:
            continue
        by_pid.setdefault(pid, {})
        # One label per season; keep the first seen if a CSV ever lists a pid twice.
        by_pid[pid].setdefault(season, cls)

    out = {}
    for pid, seasons in by_pid.items():
        first = min(seasons)
        if seasons[first] != "Fr":
            continue
        used = sum(1 for s in seasons if s < current_season) + 1   # current season always counts
        out[pid] = {
            "remaining": max(0, TOTAL_SEASONS - used),
            "first_season": first,
            "seasons_used": used,
        }
    return out


def fetch_players(db):
    from db_retry import run_query
    rows, start = [], 0
    while True:
        res = run_query(db.table("players").select(f"id, name, current_team, torvik_pid, on_board, {COLUMN}")
                        .range(start, start + 999))
        batch = res.data or []
        rows.extend(batch)
        if len(batch) < 1000:
            return rows
        start += 1000


def plan_updates(players, computed):
    """Pure: players rows + computed -> {new_value: [player ids]} for rows whose value changes.

    Only rows with a torvik_pid are considered. A pid row that no longer
    qualifies is cleared to NULL so a stale number can't linger.
    """
    changes = {}
    for p in players:
        pid = p.get("torvik_pid")
        if pid is None:
            continue
        info = computed.get(int(pid))
        new = info["remaining"] if info else None
        if p.get(COLUMN) != new:
            changes.setdefault(new, []).append(p["id"])
    return changes


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("--year", type=int, required=True, help="Current season (e.g. 2027 for 2026-27).")
    ap.add_argument("--write", action="store_true", help="Write to players.eligibility_remaining.")
    ap.add_argument("--report", help="Write a per-player CSV (pid, name, first season, seasons used, remaining).")
    args = ap.parse_args()

    appearances, missing = load_appearances(args.year)
    if missing:
        print(f"  ! no CSV for season(s) {missing} — their seasons can't count, so results may run high.")
    computed = compute_remaining(appearances, args.year)
    current_pids = {pid for pid, season, _ in appearances if season == args.year}
    print(f"\nSeasons {FIRST_DATA_SEASON}-{args.year}: {len(appearances)} player-season rows.")
    print(f"Players in the {args.year} CSV: {len(current_pids)}; "
          f"freshman start in our data: {len(current_pids & computed.keys())}")
    dist = Counter(computed[p]["remaining"] for p in current_pids & computed.keys())
    print("  remaining after this season:", dict(sorted(dist.items())))

    if args.report:
        names = {}
        for season in (args.year,):
            path = csv_path_for(season)
            if path:
                df = read_trank_csv(path)
                for pid, name, team, yr in zip(pd.to_numeric(df["pid"], errors="coerce"), df["player_name"], df["team"], df["yr"]):
                    if pd.notna(pid):
                        names[int(pid)] = (name, team, yr)
        with open(args.report, "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["torvik_pid", "name", "team", f"class_{args.year}", "first_season", "seasons_used", "remaining"])
            for pid in sorted(current_pids & computed.keys()):
                c = computed[pid]
                name, team, yr = names.get(pid, ("", "", ""))
                w.writerow([pid, name, team, yr, c["first_season"], c["seasons_used"], c["remaining"]])
        print(f"  report -> {args.report}")

    if not args.write:
        print("\nPreview only. Re-run with --write to update players.eligibility_remaining.")
        return

    url, key = os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_KEY")
    if not url or not key:
        sys.exit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY (env or .env.local) to --write.")
    from supabase import create_client
    from db_retry import run_query
    db = create_client(url, key)
    try:
        run_query(db.table("players").select(COLUMN).limit(1))
    except Exception as e:
        sys.exit(f"players.{COLUMN} is missing — run supabase/add_eligibility_remaining.sql first. ({e})")

    players = fetch_players(db)
    with_pid = sum(1 for p in players if p.get("torvik_pid") is not None)
    on_board = [p for p in players if p.get("on_board")]
    print(f"\nplayers rows: {len(players)} ({with_pid} with a torvik_pid). "
          f"On the board: {len(on_board)}, of which "
          f"{sum(1 for p in on_board if p.get('torvik_pid') is not None and int(p['torvik_pid']) in computed)} get a value.")
    changes = plan_updates(players, computed)
    total = sum(len(v) for v in changes.values())
    print(f"Rows to update: {total} " + str({k: len(v) for k, v in changes.items()}))
    for value, ids in changes.items():
        for i in range(0, len(ids), 200):
            run_query(db.table("players").update({COLUMN: value}).in_("id", ids[i:i + 200]))
    print(f"Done: {total} rows written.")


if __name__ == "__main__":
    main()
