"""
assign_archetypes.py — Assign Player Archetypes (Definitions Draft v1) per player-season
=======================================================================================
Runner for the pure engine in `archetypes.py`. Gathers every input the spec
needs for one season, classifies each player-season, prints a coverage +
distribution report, and (only with --write) stores the result on that
season's `player_stats` / `w_player_stats` row.

THIS IS NOT LIVE YET. Two prerequisites, per the spec owner:
  1. The old archetypes must be cleared (supabase/clear_mens_archetypes.sql
     empties archetype_defs + players.archetype*). --sync-board refuses to
     run while archetype_defs still has rows, because Admin -> Archetypes ->
     Recompute would overwrite players.archetype from the old defs.
  2. The play-by-play assisted-share data (assisted_pct_rim/mid/three, from
     import_pbp_shot_assists.py) must be in Supabase for the season, or
     Shot Difficulty is blank and every rule that reads it is "not met".
Until then, run it without --write to see what it WOULD assign.

For the live (newest) season only on-board players are classified;
off-board players' stats rows for it are skipped.

Where each input comes from (INPUT_SOURCES below -- the one place to change
when a data location is confirmed):
  - sei/ath/ris/dds/cdi/shot_difficulty: player_stats row for --year. From
    2027 (archetypes.FIRST_SHRUNK_SEASON) these are shrunk toward 50, so each
    is re-ranked within Guard/Wing/Forward/Big first
    (archetypes.rank_within_position), like the card letter grades.
  - usg, ast_to, three_pct: player_stats (usg, ast_tov, torvik_3p_pct)
  - tpa_pg, blk_40, rim_share, rim_fg_pct: derived from the season's Torvik
    CSV (--csv), joined on torvik_pid. Supabase stores none of these as-is
    (player_stats.torvik_rim_pct is at-rim FG% but there's no rim-attempt
    count to build rim share from, and blk_40 / "3pg" come from the
    Sports-Reference scrape, which doesn't cover every player).
  - position bucket: Torvik role (CSV) -> normalise_pos, else the player's
    stored positions -> _bucket_from_positions, same order torvik_metrics.py
    uses. Unlike torvik_metrics, there is NO "Wing" last-resort default here:
    the spec says a player with no Guard/Wing/Forward/Big position gets no
    archetype.

Prerequisites for --write / --seed-params / --sync-board: run
supabase/archetypes_v2.sql once in the Supabase SQL Editor.

Usage:
    python assign_archetypes.py --year 2026                         # report only
    python assign_archetypes.py --year 2027 --csv data/torvik_2027.csv
    python assign_archetypes.py --year 2026 --preview-csv out.csv   # per-player dump
    python assign_archetypes.py --year 2026 --write                 # store on player_stats
    python assign_archetypes.py --year 2026 --write --sync-board    # + players.archetype
    python assign_archetypes.py --seed-params                       # defaults -> archetype_params
    python assign_archetypes.py --year 2026 --womens ...            # w_* tables

Environment variables (or .env.local, same as run_season_pipeline.py):
    SUPABASE_URL, SUPABASE_SERVICE_KEY
"""

import argparse
import csv
import json
import math
import os
import sys
from collections import Counter, defaultdict

try:
    from dotenv import load_dotenv
    load_dotenv(".env.local")
except ImportError:
    pass

import archetypes as A

# ── Per-sport config (fork model: separate tables, never cross-read) ──────────
SPORTS = {
    "mens": {
        "players": "players",
        "stats": "player_stats",
        "params": "archetype_params",
        "old_defs": "archetype_defs",
        # torvik_<year>.csv is the live file from 2027 on; trank_data_<year>.csv
        # holds earlier seasons (and a stale Nov 8 precursor for 2027).
        "default_csv": ["data/torvik_{year}.csv", "data/trank_data_{year}.csv"],
        "metrics_module": "torvik_metrics",
    },
    "womens": {
        "players": "w_players",
        "stats": "w_player_stats",
        "params": "w_archetype_params",
        "old_defs": "w_archetype_defs",
        "default_csv": ["data/trank_ncaaw_{year}.csv"],
        "metrics_module": "torvik_metrics_w",
    },
}

# ── Where each spec input lives ───────────────────────────────────────────────
# ("stats", column[, scale])  -> player_stats/w_player_stats column for --year,
#                                multiplied by `scale` if given
# ("csv", derived_name)       -> derived from the Torvik CSV (see derive_csv_stats)
# A list = try each in order, first non-missing wins.
# None = location not confirmed yet -> always missing -> rules needing it
#        are "not met" (spec section 2), never guessed.
INPUT_SOURCES = {
    "sei":             ("stats", "sei"),
    "ath":             ("stats", "ath"),
    "ris":             ("stats", "ris"),
    "dds":             ("stats", "dds"),
    "cdi":             ("stats", "cdi"),
    "shot_difficulty": ("stats", "shot_difficulty"),
    "usg":             [("stats", "usg"), ("csv", "usg")],
    "ast_to":          [("stats", "ast_tov"), ("csv", "ast_to")],
    # torvik_3p_pct is Torvik's TP_per, already a decimal. "3p_pct" is the
    # same number x100 (torvik_metrics.py rounds it to 1dp for display).
    "three_pct":       [("stats", "torvik_3p_pct"), ("stats", "3p_pct", 0.01), ("csv", "three_pct")],
    "tpa_pg":          ("csv", "tpa_pg"),
    "blk_40":          ("csv", "blk_40"),
    "rim_share":       ("csv", "rim_share"),
    "rim_fg_pct":      ("csv", "rim_fg_pct"),
    "orb_pct":         ("csv", "orb_pct"),
    "drb_pct":         ("csv", "drb_pct"),
    "stl_40":          ("csv", "stl_40"),
    "min_pct":         ("csv", "min_pct"),
    "ast_pct":         ("csv", "ast_pct"),
    "ast_rank":        None,  # added by archetypes.rank_within_position
    "off_ball_shooter": ("csv", "off_ball_shooter"),  # added by add_off_ball_shooters
}

STATS_COLUMNS = sorted({
    src[1]
    for spec in INPUT_SOURCES.values() if spec
    for src in (spec if isinstance(spec, list) else [spec])
    if src[0] == "stats"
})


def _num(v):
    return A._num(v)


def _div(a, b):
    a, b = _num(a), _num(b)
    if a is None or b is None or b == 0:
        return None
    return a / b


# ── Torvik CSV -> raw stats ───────────────────────────────────────────────────
def derive_csv_stats(row):
    """Raw spec stats from one Torvik CSV row (a dict / pandas row).

    Rim (spec: "including dunks") is the CSV's rimmade / rimmade+rimmiss AS
    IS -- those columns ALREADY include dunks. Verified 2026-12-02 against
    data/trank_data_2026.csv: for 1054 players with 5+ dunk attempts,
    rim + mid attempts == twoPA for 98.6% of them and dunk attempts <= rim
    attempts for 100%, i.e. dunks are a subset of rim, not a separate bucket.
    Adding dunksmade/dunksmiss on top (as torvik_metrics._shot_bucket_attempts
    currently does) double-counts them -- flagged, not changed here.

    Torvik's `mp` is minutes PER GAME and `blk` is blocks PER GAME (max mp in
    the 2026 CSV is ~39.8), so BLK/40 = blk / mp * 40. TPA is a season total
    -> per game via GP.
    """
    g = lambda k: _num(row.get(k))
    rim_att = g("rimmade+rimmiss")
    rim_made = g("rimmade")
    fga = None
    if g("twoPA") is not None and g("TPA") is not None:
        fga = g("twoPA") + g("TPA")
    blk_40 = _div(g("blk"), g("mp"))
    stl_40 = _div(g("stl"), g("mp"))
    return {
        "usg":        g("usg"),
        "ast_to":     g("ast/tov"),
        "three_pct":  g("TP_per"),
        "tpa_pg":     _div(g("TPA"), g("GP")),
        "blk_40":     blk_40 * 40 if blk_40 is not None else None,
        "rim_share":  _div(rim_att, fga),
        "rim_fg_pct": _div(rim_made, rim_att),
        "orb_pct":    g("ORB_per"),
        "drb_pct":    g("DRB_per"),
        "stl_40":     stl_40 * 40 if stl_40 is not None else None,
        "min_pct":    g("Min_per"),
        "ast_pct":    g("AST_per"),
        "_role":      row.get("role"),
    }


def load_csv_by_pid(path, metrics):
    """{torvik_pid: derived stats}. Reads through the metrics module's
    read_trank_csv() -- never a bare pd.read_csv (CLAUDE.md: Barttorvik CSVs
    are often headerless or short-headered, which silently misaligns every
    column)."""
    df = metrics.read_trank_csv(path)
    out = {}
    for _, row in df.iterrows():
        pid = _num(row.get("pid"))
        if pid is None:
            continue
        out[int(pid)] = derive_csv_stats(row)
    return out


def add_off_ball_shooters(csv_by_pid, path, metrics, year, assisted_by_pid, womens=False):
    """Set off_ball_shooter (0 / 1 / 2 = proven elite) on each CSV row, using
    the same rule as the men's NIL bonus (off_ball_shooting.py)."""
    import pandas as pd
    from off_ball_shooting import CSV_NAMES, W_CSV_NAMES, load_config, load_prior_threes, off_ball_shooters
    df = metrics.read_trank_csv(path)
    df = df[pd.to_numeric(df["pid"], errors="coerce").notna()].drop_duplicates("pid").reset_index(drop=True)
    assisted = pd.Series([assisted_by_pid.get(int(p)) for p in df["pid"]], index=df.index, dtype="float64")
    obs = off_ball_shooters(df, assisted, load_prior_threes(
                                year, metrics.read_trank_csv, names=W_CSV_NAMES if womens else CSV_NAMES),
                            df["Min_per"] >= 20, load_config(womens))
    for pid, q, e in zip(df["pid"], obs["qualifies"], obs["elite"]):
        csv_by_pid[int(pid)]["off_ball_shooter"] = 2 if e else 1 if q else 0


# ── Input assembly ────────────────────────────────────────────────────────────
def gather_inputs(stats_row, csv_row):
    stats_row = stats_row or {}
    csv_row = csv_row or {}
    out = {}
    for key, spec in INPUT_SOURCES.items():
        val = None
        for src in (spec if isinstance(spec, list) else [spec]) if spec else []:
            if src[0] == "stats":
                v = _num(stats_row.get(src[1]))
                if v is not None and len(src) > 2:
                    v *= src[2]
            else:
                v = _num(csv_row.get(src[1]))
            if v is not None:
                val = v
                break
        out[key] = val
    return out


# Women only: players Barttorvik calls guards or wings but ESPN lists at one of
# these are grouped as Forwards.
# Barttorvik's roles are built around men's sizes (see espn_positions_w.py).
ESPN_FRONTCOURT = {"F", "C", "PF", "SF"}


def load_espn_positions(year):
    path = f"data/espn_positions_w_{year}.json"
    if not os.path.exists(path):
        sys.exit(f"{path} not found. Run: python espn_positions_w.py --year {year}")
    with open(path, encoding="utf-8") as f:
        return {int(k): v for k, v in json.load(f).items()}


def bucket_for(csv_row, positions, metrics, espn_position=None):
    bucket = _torvik_bucket(csv_row, positions, metrics)
    return "Forward" if bucket in ("Guard", "Wing") and espn_position in ESPN_FRONTCOURT else bucket


def _torvik_bucket(csv_row, positions, metrics):
    role = (csv_row or {}).get("_role")
    role_str = str(role).strip().lower() if role is not None else ""
    if role_str and role_str != "nan":
        return metrics.normalise_pos(role)
    if positions:
        return metrics._bucket_from_positions(positions)
    return None


# ── Supabase I/O ──────────────────────────────────────────────────────────────
def fetch_all(db, table, select, eq=None, page=1000, order="id"):
    # `order` must name a unique column: .range() paging with no ORDER BY can
    # return a row twice and skip another (see CLAUDE.md, 2027 season data).
    from db_retry import run_query
    rows, offset = [], 0
    while True:
        q = db.table(table).select(select)
        for k, v in (eq or {}).items():
            q = q.eq(k, v)
        batch = run_query(q.order(order).range(offset, offset + page - 1)).data or []
        rows.extend(batch)
        if len(batch) < page:
            # Defensive: drop any row a page boundary returned twice.
            if rows and order in rows[0]:
                rows = list({r[order]: r for r in rows}.values())
            return rows
        offset += page


def run_query_newest_season(db, table):
    """Newest calendar_year in the stats table, or None."""
    from db_retry import run_query
    rows = run_query(db.table(table).select("calendar_year")
                     .not_.is_("calendar_year", "null")
                     .order("calendar_year", desc=True).limit(1)).data or []
    return int(rows[0]["calendar_year"]) if rows else None


def load_param_overrides(db, table):
    try:
        rows = fetch_all(db, table, "key, value", order="key")
    except Exception as e:
        print(f"  ⚠ Could not read {table} ({e}) — using built-in DEFAULT_PARAMS. "
              f"Run supabase/archetypes_v2.sql to create it.")
        return {}
    return {r["key"]: r["value"] for r in rows if r.get("value") is not None}


def seed_params(db, table, defaults):
    from db_retry import run_query
    rows = [{"key": k, "value": v} for k, v in defaults.items()]
    # ignore_duplicates: never overwrite a cutoff someone already tuned.
    run_query(db.table(table).upsert(rows, on_conflict="key", ignore_duplicates=True))
    print(f"Seeded {len(rows)} default parameters into {table} (existing keys left untouched).")


# ── Report ────────────────────────────────────────────────────────────────────
def print_report(records, n_no_bucket, n_no_stats):
    print(f"\n{'=' * 72}")
    print(f"  ARCHETYPES — {len(records)} classified player-seasons")
    print(f"  (skipped: {n_no_bucket} with no Guard/Wing/Forward/Big position, "
          f"{n_no_stats} with no stats row for the season)")
    print(f"{'=' * 72}")

    # Input coverage per group, so a missing data source is obvious.
    print("\n  Input coverage (share of classified players with a non-missing value):")
    by_group = defaultdict(list)
    for r in records:
        by_group[r["result"]["group"]].append(r)
    print(f"  {'input':<16}" + "".join(f"{g:>10}" for g in A.GROUPS))
    for key in A.ALL_INPUTS:
        line = f"  {key:<16}"
        for g in A.GROUPS:
            rows = by_group.get(g, [])
            if key not in A.inputs_needed(g):
                line += f"{'—':>10}"
            elif not rows:
                line += f"{'':>10}"
            else:
                have = sum(1 for r in rows if r["inputs"].get(key) is not None)
                line += f"{have / len(rows):>9.0%} "
        print(line)

    for g in A.GROUPS:
        rows = by_group.get(g, [])
        if not rows:
            continue
        print(f"\n  ── {g.title()}s ({len(rows)}) {'─' * 50}")
        counts = Counter(r["result"]["base"] for r in rows)
        elites = Counter(r["result"]["base"] for r in rows if r["result"]["elite"])
        order = list(dict.fromkeys(label for _s, label, _c in A.RULES[g]))
        for label in order:
            n = counts.get(label, 0)
            e = elites.get(label, 0)
            print(f"  {label:<26} {n:>5}  {n / len(rows):>5.1%}" + (f"   (Elite: {e})" if e else ""))

    warnings = A.distribution_warnings(r["result"] for r in records)
    if warnings:
        print("\n  Spec section 12 checks:")
        for w in warnings:
            print(f"   ⚠ {w}")
    print()


# ── Main ──────────────────────────────────────────────────────────────────────
def parse_args():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--year", type=int, help="calendar_year of the season to classify")
    p.add_argument("--womens", action="store_true", help="w_players / w_player_stats / w_archetype_params")
    p.add_argument("--csv", help="Torvik trank CSV for the season (default: data/torvik_<year>.csv, "
                                 "else data/trank_data_<year>.csv; women's: data/trank_ncaaw_<year>.csv)")
    p.add_argument("--preview-csv", help="Write every player's inputs + assignment to this CSV")
    p.add_argument("--write", action="store_true", help="Store results on the season's stats rows")
    p.add_argument("--sync-board", action="store_true",
                   help="Also copy the label to players.archetype/archetypes (skips archetype_override). "
                        "Refused while the old archetype_defs table still has rows.")
    p.add_argument("--seed-params", action="store_true",
                   help="Insert DEFAULT_PARAMS into the params table (never overwrites existing keys) and exit")
    return p.parse_args()


def main():
    args = parse_args()
    sport = SPORTS["womens" if args.womens else "mens"]

    url, key = os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_KEY", "")
    if not url or not key:
        sys.exit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY (or put them in .env.local).")
    from supabase import create_client
    db = create_client(url, key)

    if args.seed_params:
        seed_params(db, sport["params"], A.W_DEFAULT_PARAMS if args.womens else A.DEFAULT_PARAMS)
        return
    if not args.year:
        sys.exit("--year is required")
    if args.sync_board and not args.write:
        sys.exit("--sync-board needs --write")

    metrics = __import__(sport["metrics_module"])

    defaults = A.W_DEFAULT_PARAMS if args.womens else A.DEFAULT_PARAMS
    params = A.resolve_params(load_param_overrides(db, sport["params"]), defaults)
    n_over = sum(1 for k, v in params.items() if v != defaults[k])
    print(f"Parameters: {len(params)} ({n_over} overridden from {sport['params']})")

    csv_path = args.csv or next(
        (c.format(year=args.year) for c in sport["default_csv"] if os.path.exists(c.format(year=args.year))),
        sport["default_csv"][0].format(year=args.year))
    csv_by_pid = {}
    if os.path.exists(csv_path):
        csv_by_pid = load_csv_by_pid(csv_path, metrics)
        print(f"Torvik CSV: {csv_path} — {len(csv_by_pid)} rows with a pid")
    else:
        print(f"  ⚠ Torvik CSV {csv_path} not found — 3PA/G, BLK/40, rim share and at-rim FG% "
              f"will be missing for everyone (pass --csv).")

    print(f"Fetching {sport['stats']} for {args.year} …")
    select_cols = ", ".join(["id", "player_id"] + STATS_COLUMNS + ["assisted_pct_three"])
    stats_rows = fetch_all(db, sport["stats"], select_cols, eq={"calendar_year": args.year})
    stats_by_player = {r["player_id"]: r for r in stats_rows}
    print(f"  {len(stats_rows)} stats rows")

    print(f"Fetching {sport['players']} …")
    players = fetch_all(db, sport["players"], "id, name, current_team, torvik_pid, positions, on_board"
                        + (", archetype_override" if args.sync_board else ""))
    print(f"  {len(players)} players")

    if csv_by_pid:
        assisted = {int(p["torvik_pid"]): _num((stats_by_player.get(p["id"]) or {}).get("assisted_pct_three"))
                    for p in players if p.get("torvik_pid") is not None}
        add_off_ball_shooters(csv_by_pid, csv_path, metrics, args.year, assisted,
                              womens=args.womens)

    # The live (newest) season only classifies players on the board. Its
    # stats table also holds rows for players who have since left the board,
    # some never shrunk (left over from an earlier run); they'd get labels
    # nobody sees and would distort the within-position ranking below. Past
    # seasons keep everyone, since departed players really played them.
    # Same rule as inSeasonGradePool() in src/lib/metricGrades.js.
    newest = run_query_newest_season(db, sport["stats"])
    live_only = newest is not None and args.year == newest
    if live_only:
        print(f"  {args.year} is the live season: classifying on-board players only")

    espn = load_espn_positions(args.year) if args.womens else {}
    pending, n_no_bucket, n_no_stats, n_off_board = [], 0, 0, 0
    for p in players:
        stats = stats_by_player.get(p["id"])
        if not stats:
            n_no_stats += 1
            continue
        if live_only and p.get("on_board") is False:
            n_off_board += 1
            continue
        pid = _num(p.get("torvik_pid"))
        csv_row = csv_by_pid.get(int(pid)) if pid is not None else None
        bucket = bucket_for(csv_row, p.get("positions"), metrics,
                            espn.get(int(pid)) if pid is not None else None)
        if A.group_for_bucket(bucket) is None:
            n_no_bucket += 1
            continue
        pending.append({"player": p, "stats_id": stats["id"], "bucket": bucket,
                        "scores": gather_inputs(stats, csv_row)})

    # Shrunk seasons: re-rank the composites within position before the
    # percentile cutoffs apply (see archetypes.rank_within_position).
    if args.year >= A.FIRST_SHRUNK_SEASON:
        print(f"  Ranking composites within position ({args.year} metrics are shrunk toward 50)")
        ranked = A.rank_within_position([(r["bucket"], r["scores"]) for r in pending])
    else:
        ranked = A.add_passing_rank([dict(r["scores"]) for r in pending], [r["bucket"] for r in pending])

    records = []
    for r, inputs in zip(pending, ranked):
        r["inputs"] = inputs
        r["result"] = A.classify(inputs, r["bucket"], params)
        records.append(r)

    if n_off_board:
        print(f"  skipped {n_off_board} off-board players with {args.year} stats rows")
    print_report(records, n_no_bucket, n_no_stats)

    if args.preview_csv:
        fields = (["name", "team", "bucket", "group", "label", "base", "elite", "count95", "count90"]
                  + A.ALL_INPUTS + [f"{k}_score" for k in A.COMPOSITES])
        with open(args.preview_csv, "w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=fields)
            w.writeheader()
            for r in records:
                w.writerow({"name": r["player"].get("name"), "team": r["player"].get("current_team"),
                            "bucket": r["bucket"], **{k: r["result"][k] for k in
                            ("group", "label", "base", "elite", "count95", "count90")}, **r["inputs"],
                            **{f"{k}_score": r["scores"].get(k) for k in A.COMPOSITES}})
        print(f"Preview written to {args.preview_csv}")

    if not args.write:
        print("Report only — re-run with --write to store results.")
        return

    from db_retry import run_query

    if args.sync_board:
        old = run_query(db.table(sport["old_defs"]).select("id", count="exact").limit(1))
        if (old.count or 0) > 0:
            sys.exit(f"Refusing --sync-board: {sport['old_defs']} still has {old.count} old definitions. "
                     f"Clear the old archetypes first (supabase/clear_mens_archetypes.sql), otherwise "
                     f"Admin -> Archetypes -> Recompute will overwrite these labels.")

    def _clean(v):
        return None if isinstance(v, float) and math.isnan(v) else v

    print(f"Writing {len(records)} rows to {sport['stats']} …")
    for i, r in enumerate(records, 1):
        res = r["result"]
        run_query(db.table(sport["stats"]).update({
            "archetype":          res["label"],
            "archetype_base":     res["base"],
            "archetype_elite":    res["elite"],
            "archetype_group":    res["group"],
            "archetype_count95":  res["count95"],
            "archetype_count90":  res["count90"],
            # Exact inputs this label was decided from, so a later
            # re-tune or a "why is X a Stretch Big" question can be
            # answered without re-deriving the CSV.
            # The composites here are the within-position ranks the rules
            # read; "<metric>_score" keeps the stored (shrunk) metric beside it.
            "archetype_inputs":   json.loads(json.dumps({
                **{k: _clean(v) for k, v in r["inputs"].items()},
                **{f"{k}_score": _clean(r["scores"].get(k)) for k in A.COMPOSITES},
            })),
        }).eq("id", r["stats_id"]))
        if args.sync_board and r["player"].get("archetype_override") is None:
            run_query(db.table(sport["players"]).update({
                "archetype": res["label"],
                "archetypes": [res["label"]],
            }).eq("id", r["player"]["id"]))
        if i % 500 == 0:
            print(f"  {i}/{len(records)}")
    print("Done.")


if __name__ == "__main__":
    main()
