"""
import_pbp_shot_assists.py — Fill assisted_pct_rim/mid/three from Torvik's PBP data
======================================================================================
Source: https://barttorvik.com/{year}_pbp_playerstat_array.json?csv=1

Each row is a 15-element array, no field names:
  [torvik_pid, name, school,
   rim_made, rim_missed, rim_assisted,
   mid_made, mid_missed, mid_assisted,
   three_made, three_missed, three_assisted,
   dunk_made, dunk_missed, dunk_assisted]

Confirmed by cross-referencing against trank_data_2026.csv: the leading
integer is Barttorvik's own `pid` — the same value already stored as
players.torvik_pid / w_players.torvik_pid. Matching on it is direct and
far more reliable than the name/team fuzzy matching match_utils exists for.

Per the BTP Metrics Spec, the "rim" shot bucket includes dunks — Torvik
tracks them as a separate category (confirmed: dunk counts don't overlap
with rim counts in this data), so this script sums dunk_made/missed/assisted
into rim before computing assisted_pct_rim. Mid and three are used as-is.

A bucket with 0 makes gets no value written for that bucket — this script
leaves "no data yet" (null) distinct from "confirmed zero assisted share"
(0.0). torvik_metrics.py's compute_shot_difficulty applies the spec's
"missing counts as 0" rule when it reads these columns, not this importer.

Run this BEFORE torvik_metrics.py, not after. If a matched player has no
player_stats/w_player_stats row yet for --season, this script INSERTS a
sparse one (player_id, calendar_year, name, school, assisted_pct_rim/mid/
three — nothing else) rather than skipping. torvik_metrics.py's own
upsert finds that row by (player_id, calendar_year) and UPDATEs it,
filling in cdi/dds/sei/etc. without touching the assisted_pct_* columns
(a Supabase .update() only sets the keys in its own patch) — so a single
torvik_metrics.py run after this one produces a complete row, Shot
Difficulty/Adjusted SEI/Shot Creation included. No second pass needed.

Usage:
    python import_pbp_shot_assists.py --season 2027 --dry-run
    python import_pbp_shot_assists.py --season 2027
    python import_pbp_shot_assists.py --season 2027 --sport women
    python import_pbp_shot_assists.py --season 2027 --json data/my_local_copy.json   # skip the network fetch

Environment variables:
    SUPABASE_URL, SUPABASE_SERVICE_KEY
"""

import argparse
import os
import sys

try:
    import requests
except ImportError:
    sys.exit("Run: pip install requests")

try:
    from supabase import create_client
except ImportError:
    sys.exit("Run: pip install supabase")

from bulk_save import Saver, finish
from db_retry import run_query

SUPABASE_URL         = os.environ.get("SUPABASE_URL", "")
SUPABASE_SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_KEY", "")

PAGE  = 1000
CHUNK = 500

SPORTS = {
    "men":   {"players_table": "players",   "stats_table": "player_stats"},
    "women": {"players_table": "w_players", "stats_table": "w_player_stats"},
}

# Column index map into each 15-element row — named here once so the rest
# of the script doesn't scatter magic indices.
IDX = {
    "pid": 0, "name": 1, "school": 2,
    "rim_made": 3, "rim_missed": 4, "rim_assisted": 5,
    "mid_made": 6, "mid_missed": 7, "mid_assisted": 8,
    "three_made": 9, "three_missed": 10, "three_assisted": 11,
    "dunk_made": 12, "dunk_missed": 13, "dunk_assisted": 14,
}


def parse_args():
    p = argparse.ArgumentParser()
    p.add_argument("--season", type=int, required=True, help="Season year, e.g. 2027 (matches the PBP JSON's {year} and player_stats.calendar_year)")
    p.add_argument("--sport", choices=["men", "women"], default="men")
    p.add_argument("--json", type=str, default=None, help="Local JSON file instead of fetching from barttorvik.com")
    p.add_argument("--dry-run", action="store_true", help="Preview counts and match rate only, no writes")
    p.add_argument("--one-by-one", action="store_true",
                   help="Save one row at a time, the slower backup to bulk_save.py's groups")
    return p.parse_args()


def fetch_pbp_json(season, local_path):
    if local_path:
        import json
        with open(local_path) as f:
            return json.load(f)
    url = f"https://barttorvik.com/{season}_pbp_playerstat_array.json?csv=1"
    print(f"Fetching {url} …")
    resp = requests.get(url, timeout=60)
    resp.raise_for_status()
    return resp.json()


def assisted_share(assisted, made):
    """None (not 0) when there are no makes to compute a share from —
    distinguishes 'no data' from 'confirmed zero assisted share'."""
    if not made:
        return None
    return round(assisted / made, 4)


def build_rows(pbp, season):
    """15-element arrays -> {torvik_pid: {assisted_pct_rim/mid/three}},
    with dunks summed into rim per the spec."""
    out = {}
    skipped_bad_shape = 0
    for r in pbp:
        if len(r) < 15:
            skipped_bad_shape += 1
            continue
        pid = r[IDX["pid"]]

        rim_made      = (r[IDX["rim_made"]]      or 0) + (r[IDX["dunk_made"]]      or 0)
        rim_assisted  = (r[IDX["rim_assisted"]]  or 0) + (r[IDX["dunk_assisted"]]  or 0)
        mid_made      = r[IDX["mid_made"]]      or 0
        mid_assisted  = r[IDX["mid_assisted"]]  or 0
        three_made    = r[IDX["three_made"]]    or 0
        three_assisted = r[IDX["three_assisted"]] or 0

        out[pid] = {
            "assisted_pct_rim":   assisted_share(rim_assisted, rim_made),
            "assisted_pct_mid":   assisted_share(mid_assisted, mid_made),
            "assisted_pct_three": assisted_share(three_assisted, three_made),
        }
    if skipped_bad_shape:
        print(f"  ⚠ Skipped {skipped_bad_shape} row(s) with fewer than 15 fields — unexpected shape")
    return out


def fetch_all(sb, table, columns, filters=None):
    rows, page = [], 0
    while True:
        q = sb.table(table).select(columns).order("id").range(page * PAGE, (page + 1) * PAGE - 1)
        if filters:
            for apply_filter in filters:
                q = apply_filter(q)
        res = run_query(q)
        batch = res.data or []
        rows.extend(batch)
        if len(batch) < PAGE:
            break
        page += 1
    # Defensive: drop any row a page boundary returned twice.
    if rows and "id" in rows[0]:
        rows = list({r["id"]: r for r in rows}.values())
    return rows


def chunked(seq, size):
    for i in range(0, len(seq), size):
        yield seq[i:i + size]


def main():
    args = parse_args()
    cfg = SPORTS[args.sport]

    pbp = fetch_pbp_json(args.season, args.json)
    print(f"  {len(pbp)} players in the PBP data")

    by_pid = build_rows(pbp, args.season)
    with_any_data = sum(1 for v in by_pid.values() if any(x is not None for x in v.values()))
    print(f"  {with_any_data}/{len(by_pid)} have at least one bucket with makes (the rest had 0 makes everywhere — no assisted share to compute)")

    # name/school per pid, for the sparse-row insert path below — the PBP
    # source's own values, not a DB lookup (there's no players row to read
    # them from yet for a brand-new player).
    pid_to_name_school = {r[IDX["pid"]]: (r[IDX["name"]], r[IDX["school"]]) for r in pbp if len(r) >= 15}

    if not SUPABASE_URL or not SUPABASE_SERVICE_KEY:
        sys.exit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY.")
    sb = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)

    print(f"\nFetching {cfg['players_table']} (id, torvik_pid) …")
    players = fetch_all(sb, cfg["players_table"], "id, torvik_pid",
                         [lambda q: q.not_.is_("torvik_pid", "null")])
    pid_to_player_id = {p["torvik_pid"]: p["id"] for p in players}
    print(f"  {len(pid_to_player_id)} players with a torvik_pid")

    print(f"\nFetching existing {cfg['stats_table']} rows for season {args.season} …")
    stats_rows = fetch_all(sb, cfg["stats_table"], "id, player_id",
                            [lambda q: q.eq("calendar_year", args.season)])
    player_id_to_stats_id = {r["player_id"]: r["id"] for r in stats_rows}
    print(f"  {len(player_id_to_stats_id)} {cfg['stats_table']} row(s) for season {args.season}")

    updates = []
    inserts = []
    no_player_match = 0
    for pid, vals in by_pid.items():
        if all(v is None for v in vals.values()):
            continue  # nothing to write either way
        player_id = pid_to_player_id.get(pid)
        if not player_id:
            no_player_match += 1
            continue
        stats_id = player_id_to_stats_id.get(player_id)
        if stats_id:
            updates.append((stats_id, vals))
        else:
            name, school = pid_to_name_school.get(pid, (None, None))
            inserts.append({
                "player_id": player_id,
                "calendar_year": args.season,
                "name": name,
                "school": school,
                **vals,
            })

    print(f"\n{len(updates)} existing {cfg['stats_table']} row(s) to update, {len(inserts)} new sparse row(s) to insert.")
    if no_player_match:
        print(f"  ⚠ {no_player_match} PBP player(s) with a torvik_pid not found in {cfg['players_table']} at all — not on this team's/sport's roster, skipped.")

    if args.dry_run:
        print("\n(dry-run — nothing written)")
        for stats_id, vals in updates[:3]:
            print(f"  sample update: stats_id={stats_id} -> {vals}")
        for row in inserts[:3]:
            print(f"  sample insert: {row}")
        return

    saver = Saver(sb, cfg["stats_table"], ("player_id",), one_by_one=args.one_by_one or None)
    written = 0
    for stats_id, vals in updates:
        saver.update(stats_id, vals)
        written += 1
        if written % 500 == 0:
            print(f"  ... {written}/{len(updates)} updated")

    created = 0
    for chunk in chunked(inserts, CHUNK):
        run_query(sb.table(cfg["stats_table"]).insert(chunk))
        created += len(chunk)
        if created % 500 == 0:
            print(f"  ... {created}/{len(inserts)} inserted")
    finish(saver)

    print(f"\nDone. Updated {saver.saved} existing row(s), inserted {created} new sparse row(s). "
          f"Run torvik_metrics.py for season {args.season} next to fill the rest of each row in.")


if __name__ == "__main__":
    main()
