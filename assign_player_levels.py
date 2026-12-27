"""
assign_player_levels.py: fill player_stats.projected_level / _ceiling
=====================================================================
Men's only, live season only. The model is transfer_study.py: what players
with this production, level and archetype did next, 2010 on. Run after
torvik_metrics.py (run_season_pipeline.py does, as its last data step).

  projected_level          highest level where the likely role (50%+ chance)
                           is Starter or better
  projected_level_ceiling  same, for what's realistic: a 1 in 3 chance to
                           start, 1 in 5 to be All-Conference (rarer, so a
                           lower line; at 1 in 5 for both, 57% of players had
                           an HM ceiling). For a player who isn't a likely
                           starter: anything with a 1 in 5 chance, at the level
                           in their label or higher

A player who isn't a starter anywhere gets the highest level where they'd be in
the rotation (50%+); failing that, LM Bench. NULL = under 8 minutes a game or 5 games. A saved label only changes once the chance
is BUFFER past the line, so a 49%/51% player doesn't flip every week.

Reads the season's CSV and play-by-play file from data/ (see
archetype_past_seasons.paths). Matched by torvik_pid only.
Needs: pip install scikit-learn, and supabase/add_projected_level.sql

    python assign_player_levels.py --year 2027                  # report only
    python assign_player_levels.py --year 2027 --preview-csv out.csv
    python assign_player_levels.py --year 2027 --write
    python assign_player_levels.py --year 2027 --write --ignore-saved   # after a rule change
"""

import argparse
import os
import sys
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor

try:
    from dotenv import load_dotenv
    load_dotenv(".env.local")
except ImportError:
    pass

LEVELS = ["LM", "MM", "HMM", "HM"]  # low to high, same order as transfer_study.LV
SHOWN = {"LM": "LM", "MM": "MM", "HMM": "MM+", "HM": "HM"}
ROLES = ["Bench", "Rotation", "Starter", "All-Conference"]
ROTATION, STARTER = 1, 2
# Chance needed for Rotation, Starter, All-Conference.
LIKELY, CEILING, BUFFER = (.50, .50, .50), (1 / 3, 1 / 3, .20), .03
CEILING_NON_STARTER = (.20, .20, .20)
COLUMNS = ("projected_level", "projected_level_ceiling")
WRITE_BATCH = 100


def headline(chances, cuts, shift=0.0, floor=0):
    """(level index, role index), looking only at levels from `floor` up.
    chances: {level: (rotation+, starter+, all-conf)}."""
    def role(lvl):
        return max([i + 1 for i, p in enumerate(chances[lvl]) if p >= cuts[i] + shift], default=0)
    for wanted in (STARTER, ROTATION):
        for i in reversed(range(floor, len(LEVELS))):
            if role(LEVELS[i]) >= wanted:
                return i, role(LEVELS[i])
    return floor, 0


def ceiling(chances, likely, shift=0.0):
    """Ceiling for a player whose projected level is `likely` (a rank)."""
    if likely[1] >= STARTER:
        return headline(chances, CEILING, shift)
    # Never below the level in their label, so it always reads as a step up.
    return max(likely, headline(chances, CEILING_NON_STARTER, shift, floor=likely[0]), key=order)


def order(rank):
    """Sort key: any starter label beats any rotation label, then level, then role."""
    return min(rank[1], STARTER), rank


def text(rank):
    return f"{SHOWN[LEVELS[rank[0]]]} {ROLES[rank[1]]}"


RANK = {text((i, r)): (i, r) for i in range(len(LEVELS)) for r in range(len(ROLES))}


def keep_or_move(rank_at, saved):
    """rank_at(shift) -> rank. Keeps `saved` while it's within BUFFER of the line."""
    old = RANK.get(saved)
    if old and order(rank_at(BUFFER)) <= order(old) <= order(rank_at(-BUFFER)):
        return old
    return rank_at(0.0)


def labels(chances, saved=None):
    saved = saved or {}
    likely = keep_or_move(lambda s: headline(chances, LIKELY, s), saved.get(COLUMNS[0]))
    top = keep_or_move(lambda s: ceiling(chances, likely, s), saved.get(COLUMNS[1]))
    if likely[1] < STARTER and top[0] < likely[0]:  # saved for a lower label
        top = ceiling(chances, likely)
    return dict(zip(COLUMNS, (text(likely), text(top))))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--year", type=int, required=True)
    p.add_argument("--csv", help="Only checked: must be the season file the model reads")
    p.add_argument("--preview-csv")
    p.add_argument("--write", action="store_true")
    p.add_argument("--ignore-saved", action="store_true", help="Skip the buffer (use after changing a rule)")
    args = p.parse_args()

    # Before numpy loads: one thread per process, the work is split by process.
    for v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
        os.environ.setdefault(v, "1")
    import pandas as pd
    import transfer_study as study
    from archetype_past_seasons import paths
    if args.year != study.LIVE_YEAR:
        sys.exit(f"transfer_study.LIVE_YEAR is {study.LIVE_YEAR}, not {args.year}. Move it at rollover.")
    if args.csv and os.path.realpath(args.csv) != os.path.realpath(paths(args.year)[0]):
        sys.exit(f"The model reads {paths(args.year)[0]}, not {args.csv}. Save the season's CSV there first.")

    url, key = os.environ.get("SUPABASE_URL", ""), os.environ.get("SUPABASE_SERVICE_KEY", "")
    if not url or not key:
        sys.exit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY (or put them in .env.local).")
    from supabase import create_client
    from assign_archetypes import fetch_all
    from db_retry import run_query
    db = create_client(url, key)

    # Check the migration before the slow part.
    have = True
    try:
        run_query(db.table("player_stats").select(COLUMNS[0]).limit(1))
        run_query(db.table("vw_players").select(COLUMNS[0]).limit(1))
    except Exception as e:
        if getattr(e, "code", None) != "42703":  # undefined column
            raise
        have = False
        if args.write:
            sys.exit("Run supabase/add_projected_level.sql in the Supabase SQL Editor first.")
        print("⚠ supabase/add_projected_level.sql hasn't been run yet; report only.")

    P = study.load()
    X = study.usable_pairs(P)
    with ProcessPoolExecutor(4) as ex:
        Z = study.backtest(X, args.year - 1, ex)
    N, ps = study.project(P, X, Z)
    chances = {int(pid): {l: ps[l][i] for l in LEVELS} for i, pid in enumerate(N.pid)}

    players = {int(r["torvik_pid"]): r for r in fetch_all(
        db, "players", "id, name, current_team, torvik_pid, on_board") if r.get("torvik_pid") is not None}
    stats = {r["player_id"]: r for r in fetch_all(
        db, "player_stats", ", ".join(("id", "player_id") + (COLUMNS if have else ())),
        eq={"calendar_year": args.year})}

    rows = []
    for pid, player in players.items():
        row = stats.get(player["id"])
        if not row or player.get("on_board") is False:
            continue
        new = labels(chances[pid], None if args.ignore_saved else row) if pid in chances else dict.fromkeys(COLUMNS)
        rows.append((player, row, new, chances.get(pid)))
    rated = [r for r in rows if r[3]]
    print(f"{len(rated)} players labelled, {len(rows) - len(rated)} without enough minutes")
    if len(rated) < 0.5 * len(chances):
        sys.exit("Fewer than half of the projected players matched the board. Nothing written.")
    counts = [Counter(r[2][c] for r in rated) for c in COLUMNS]
    print(f"\n  {'':<24}{'likely':>7}{'ceiling':>9}")
    for name in sorted(RANK, key=lambda t: order(RANK[t]), reverse=True):
        if counts[0][name] or counts[1][name]:
            print(f"  {name:<24}{counts[0][name]:>7}{counts[1][name]:>9}")

    if args.preview_csv:
        pd.DataFrame([{"name": q["name"], "team": q["current_team"], **new,
                       **{f"{l}_{k}": round(float(ch[l][i]), 3) for l in LEVELS
                          for i, k in enumerate(("rotation", "starter", "allconf"))}}
                      for q, _r, new, ch in rated]).to_csv(args.preview_csv, index=False)
        print(f"\nPreview written to {args.preview_csv}")

    todo = [(row["id"], new) for _q, row, new, _c in rows if any(row.get(c) != new[c] for c in COLUMNS)]
    if not args.write:
        print(f"\nReport only: {len(todo)} rows would change. Re-run with --write to store them.")
        return
    # Many players share a label pair, so update them by group.
    groups = defaultdict(list)
    for row_id, new in todo:
        groups[tuple(new[c] for c in COLUMNS)].append(row_id)
    for pair, ids in groups.items():
        for i in range(0, len(ids), WRITE_BATCH):
            run_query(db.table("player_stats").update(dict(zip(COLUMNS, pair)))
                      .in_("id", ids[i:i + WRITE_BATCH]))
    print(f"\nWrote {len(todo)} changed rows to player_stats.")


if __name__ == "__main__":
    main()
