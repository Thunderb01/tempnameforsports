"""
assign_player_tags.py — fill player_stats.tags and the stats behind them
========================================================================
Men's only. Rules live in player_tags.py. Run after torvik_metrics.py
(run_season_pipeline.py does, as its last data step).

Writes only: tags, three_pa_pg, to_pg, stl_per40, blk_per40, orb_per40,
drb_per40. Never stl_40/blk_40/orb_40/drb_40: torvik_metrics.py reads those
when computing RIS/ATH. Matched by torvik_pid only. For the live season only
on-board players are written. Rows that haven't changed are skipped.

Prerequisite: supabase/add_player_tags.sql

Usage:
    python assign_player_tags.py --year 2027                       # report only
    python assign_player_tags.py --year 2027 --preview-csv out.csv
    python assign_player_tags.py --year 2027 --write
"""

import argparse
import csv
import os
import sys
import threading
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

try:
    from dotenv import load_dotenv
    load_dotenv(".env.local")
except ImportError:
    pass

import pandas as pd

from player_tags import MIN_MINUTES_PCT, TAG_RULES, tags_for

STAT_COLUMNS = ["three_pa_pg", "to_pg", "stl_per40", "blk_per40", "orb_per40", "drb_per40"]
ASSISTED = ["assisted_pct_rim", "assisted_pct_mid", "assisted_pct_three"]
INDEXES = {"creation": "_cdi_raw", "sei": "_sei_raw", "ris": "_ris_raw",
           "dds": "_dds_raw", "smi": "_shot_creation_raw"}
WRITERS = 4


def build_inputs(df, metrics):
    """Add every tag input to df. Needs pos_bucket and the ASSISTED columns."""
    df = df.copy()
    qualified = df["Min_per"] >= MIN_MINUTES_PCT
    nan = float("nan")

    # The pipeline's own formulas; each leaves its raw value on df.
    metrics.compute_cdi(df, reference_mask=qualified)
    metrics.compute_dds(df, reference_mask=qualified)
    metrics.compute_sei(df, reference_mask=qualified)
    metrics.compute_ris(df, reference_mask=qualified)
    metrics.compute_shot_creation(df, reference_mask=qualified)
    # Shot Creation reads a missing assisted share as "fully unassisted", so a
    # player with no play-by-play data would look like an elite shot maker.
    df.loc[df[ASSISTED].isna().all(axis=1), "_shot_creation_raw"] = nan
    for key, raw in INDEXES.items():
        average = df[qualified].groupby("pos_bucket")[raw].mean()
        df[key] = df[raw] / df["pos_bucket"].map(average) * 100

    games, minutes = df["GP"].where(df["GP"] > 0), df["mp"].where(df["mp"] > 0)
    # Barttorvik gives 0 when there are no turnovers to divide by; with
    # assists on record that means "unknown", not a 0 ratio.
    ratio = df["ast/tov"]
    df["ast_to"] = ratio.where(~((ratio == 0) & (df["ast"] > 0)))
    # No turnover count in the CSV, so it's assists / (assists per turnover).
    df["to_pg"] = df["ast"] / ratio.where(ratio > 0)
    df["three_pa_pg"] = df["TPA"] / games
    for col, src in (("stl", "stl"), ("blk", "blk"), ("orb", "oreb"), ("drb", "dreb")):
        df[f"{col}_per40"] = df[src] / minutes * 40

    df["position"] = df["pos_bucket"]
    df["min_pct"] = df["Min_per"]
    df["three_pct"] = df["TP_per"]
    df["rim_pct"] = df["rimmade/(rimmade+rimmiss)"]
    df["rim_assisted"] = df["assisted_pct_rim"]
    df["pf_per40"] = df["pfr"]
    return df


def compute(df, metrics):
    """{torvik_pid: {"tags": [...] or None, <STAT_COLUMNS>}}, plus the inputs."""
    df = build_inputs(df, metrics)
    out = {}
    for row in df.to_dict("records"):
        patch = {c: None if pd.isna(row[c]) else round(float(row[c]), 2) for c in STAT_COLUMNS}
        out[int(row["pid"])] = {"tags": tags_for(row), **patch}
    return out, df


def changed(old, new):
    if old.get("tags") != new["tags"]:
        return True
    return any((old.get(c) is None) != (new[c] is None)
               or (new[c] is not None and abs(float(old[c]) - new[c]) > 1e-9) for c in STAT_COLUMNS)


def report(results):
    rated = [r["tags"] for r in results if r["tags"] is not None]
    counts = Counter(t for tags in rated for t in tags)
    print(f"\n  {len(rated)} players tagged, {len(results) - len(rated)} under "
          f"{MIN_MINUTES_PCT}% of minutes (stats only, no tags)")
    category = None
    for name, cat, _needs, _rule in TAG_RULES:
        if cat != category:
            category = cat
            print(f"\n  {cat}")
        print(f"    {name:<26}{counts[name]:>5}  {counts[name] / max(len(rated), 1):>4.0%}")
    print()


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--year", type=int, required=True)
    p.add_argument("--csv", help="Torvik CSV (default: data/torvik_<year>.csv, else data/trank_data_<year>.csv)")
    p.add_argument("--preview-csv", help="Write every player's tags and inputs to this CSV")
    p.add_argument("--write", action="store_true")
    args = p.parse_args()

    url, key = os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_KEY", "")
    if not url or not key:
        sys.exit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY (or put them in .env.local).")
    from supabase import create_client
    import torvik_metrics as metrics
    from assign_archetypes import bucket_for, fetch_all, run_query_newest_season
    from db_retry import run_query
    db = create_client(url, key)

    path = args.csv or next((c for c in (f"data/torvik_{args.year}.csv", f"data/trank_data_{args.year}.csv")
                             if os.path.exists(c)), None)
    if not path:
        sys.exit(f"No Torvik CSV found for {args.year}; pass --csv.")
    df = metrics.read_trank_csv(path)
    df = df[pd.to_numeric(df["pid"], errors="coerce").notna()].drop_duplicates("pid").reset_index(drop=True)
    print(f"Torvik CSV: {path}, {len(df)} players")

    stats = {r["player_id"]: r for r in fetch_all(
        db, "player_stats", ", ".join(["id", "player_id", "tags"] + STAT_COLUMNS + ASSISTED),
        eq={"calendar_year": args.year})}
    players = {int(r["torvik_pid"]): r for r in fetch_all(
        db, "players", "id, name, current_team, torvik_pid, positions, on_board") if r.get("torvik_pid") is not None}
    print(f"Supabase: {len(stats)} {args.year} stats rows, {len(players)} players with a torvik_pid")

    def assisted(pid, col):
        v = (stats.get((players.get(int(pid)) or {}).get("id")) or {}).get(col)
        return float("nan") if v is None else float(v)
    for col in ASSISTED:
        df[col] = pd.Series([assisted(pid, col) for pid in df["pid"]], index=df.index, dtype="float64")
    df["pos_bucket"] = [bucket_for({"_role": role}, (players.get(int(pid)) or {}).get("positions"), metrics)
                        for role, pid in zip(df["role"], df["pid"])]

    results, inputs = compute(df, metrics)

    live = run_query_newest_season(db, "player_stats") == args.year
    matched = []
    for pid, new in results.items():
        player = players.get(pid)
        row = stats.get(player["id"]) if player else None
        if row and not (live and player.get("on_board") is False):
            matched.append((pid, player, row, new))
    print(f"  {len(matched)} matched, {len(results) - len(matched)} CSV players without a "
          f"{args.year} stats row{' or off the board' if live else ''}")
    report([m[3] for m in matched])

    if args.preview_csv:
        by_pid = inputs.set_index("pid")
        cols = ["position", "min_pct", "usg", "ast_to", "to_pg", "three_pct", "three_pa_pg", "rim_pct",
                "rim_assisted", "pf_per40", "stl_per40", "blk_per40", "orb_per40", "drb_per40"] + list(INDEXES)
        with open(args.preview_csv, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["name", "team", "tags"] + cols)
            for pid, player, _row, new in matched:
                w.writerow([player["name"], player["current_team"],
                            "not rated" if new["tags"] is None else "; ".join(new["tags"])]
                           + [by_pid.at[pid, c] for c in cols])
        print(f"Preview written to {args.preview_csv}")

    todo = [(row["id"], new) for _pid, _player, row, new in matched if changed(row, new)]
    if not args.write:
        print(f"Report only: {len(todo)} rows would change. Re-run with --write to store them.")
        return

    print(f"Writing {len(todo)} changed rows to player_stats …")
    local = threading.local()

    def write(item):
        if not hasattr(local, "db"):
            local.db = create_client(url, key)
        run_query(local.db.table("player_stats").update(item[1]).eq("id", item[0]))
    with ThreadPoolExecutor(WRITERS) as pool:
        for i, _ in enumerate(pool.map(write, todo), 1):
            if i % 500 == 0:
                print(f"  {i}/{len(todo)}")
    print("Done.")


if __name__ == "__main__":
    main()
