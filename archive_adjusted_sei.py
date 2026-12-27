"""
archive_adjusted_sei.py -- Adjusted Scoring Efficiency for 2025 and 2026, men's.
=========================================================================
Fills player_stats.adjusted_sei, sei_diff, shot_creation and shot_difficulty for
the two past seasons the player card has buttons for. Nothing else is touched:
`sei`, NIL and OVR stay as they are.

Those seasons' stored `sei` came from older versions of the formula: three
position groups (Forward counted as Wing), a 10% minutes pool and no shrinkage.
The adjusted score is built the same way (see RECIPES), so it differs from the
stored `sei` by shot difficulty alone. The script recomputes `sei` first and
refuses to go on unless it matches what is stored.

Players are matched by torvik_pid. A row stays blank, and the card keeps
showing plain Scoring Efficiency, when the player has no pid, isn't in the
season's CSV, or isn't in the play-by-play file.

Usage:
    python archive_adjusted_sei.py             # preview, no writes
    python archive_adjusted_sei.py --write     # safe to re-run
Env: SUPABASE_URL, SUPABASE_SERVICE_KEY
"""

import argparse
import json
import sys

import pandas as pd

import archetypes as A
import torvik_metrics as T
from archetype_past_seasons import ASSISTED, BATCH, client, link_by_shot_line, paths, save_batch
from assign_archetypes import fetch_all
from import_pbp_shot_assists import build_rows

MIN_PER = 10  # both seasons were ranked against players with 10%+ of minutes
# big_ts: whether that season's `sei` left rare threes out of a Big's TS%.
RECIPES = {2025: {"big_ts": False}, 2026: {"big_ts": True}}
COLUMNS = ["adjusted_sei", "sei_diff", "shot_creation", "shot_difficulty"]


def score_season(year):
    """DataFrame indexed by torvik_pid: sei, COLUMNS, has_pbp."""
    csv_path, pbp_path = paths(year)
    with open(pbp_path) as f:
        pbp = json.load(f)
    by_pid = build_rows(pbp, year)
    df = T.read_trank_csv(csv_path)
    df["pid"] = pd.to_numeric(df["pid"], errors="coerce")
    df = df[df["pid"].notna()].drop_duplicates("pid").reset_index(drop=True)
    df["pid"] = df["pid"].astype(int)

    links = link_by_shot_line(df, pbp)
    shots = [by_pid.get(links.get(p, p)) for p in df["pid"]]
    for c in ASSISTED:
        df[c] = pd.to_numeric(pd.Series([(s or {}).get(c) for s in shots]), errors="coerce")
    has_pbp = pd.Series([s is not None for s in shots])

    groups = df["role"].apply(T.normalise_pos).replace("Forward", "Wing")
    pool = df["Min_per"] >= MIN_PER
    # compute_sei's TS% change applies to the group named "Big"; under another
    # name the group is ranked the same but skips it.
    df["pos_bucket"] = groups if RECIPES[year]["big_ts"] else groups.replace("Big", "Big, plain TS%")
    df["_sei"] = T.compute_sei(df, use_torvik=True, reference_mask=pool)
    df["pos_bucket"] = groups

    # Not in the play-by-play = unknown, so out of the pool too. (The formula
    # would read it as "never assisted".)
    known = pool & has_pbp
    difficulty, _ = T.compute_shot_difficulty(df, reference_mask=known)
    adjusted, diff = T.compute_adjusted_sei(df, reference_mask=known)
    out = pd.DataFrame({"name": df["player_name"], "team": df["team"], "min_per": df["Min_per"], "sei": df["_sei"],
                        "adjusted_sei": adjusted, "sei_diff": diff,
                        "shot_creation": T.compute_shot_creation(df, reference_mask=known),
                        "shot_difficulty": difficulty}).apply(lambda s: s if s.name in ("name", "team") else pd.to_numeric(s))
    out.loc[~has_pbp, COLUMNS] = float("nan")
    out["has_pbp"] = has_pbp
    return out.set_index(df["pid"])


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()
    db = client()
    pids = {r["id"]: r["torvik_pid"] for r in fetch_all(db, "players", "id, torvik_pid") if r["torvik_pid"]}

    batches = []
    for year in RECIPES:
        scores = score_season(year)
        stored = [r for r in fetch_all(db, "player_stats", "id, player_id, calendar_year, name, school, sei",
                                       eq={"calendar_year": year}) if r["sei"] is not None]
        matched = [(r, scores.loc[pids[r["player_id"]]]) for r in stored if pids.get(r["player_id"]) in scores.index]
        off = [r["name"] for r, s in matched if not abs(r["sei"] - s["sei"]) < 0.02]
        print(f"{year}: {len(stored)} rows with a Scoring Efficiency, {len(matched)} matched by pid, "
              f"{len(off)} whose stored value isn't reproduced")
        if off:
            sys.exit(f"  Not writing anything: {off[:10]}. Has the formula or the season's data changed?")

        rows, preview = [], []
        for r, s in matched:
            values = {c: A._num(s[c]) for c in COLUMNS}
            if values["adjusted_sei"] is None:
                continue
            rows.append({**{k: r[k] for k in ("id", "player_id", "calendar_year", "name", "school")},
                         **{c: v if v is None else round(v, 2) for c, v in values.items()}})
            preview.append(s)
        p = pd.DataFrame(preview)
        print(f"  {len(rows)} to save. Median move {p['sei_diff'].astype(float).abs().median():.1f}, "
              f"largest {p['sei_diff'].astype(float).abs().max():.1f}")
        p = p[p["min_per"] >= 60].astype({c: float for c in COLUMNS + ["sei"]})
        for title, part in (("Biggest rises", p.nlargest(6, "sei_diff")), ("Biggest drops", p.nsmallest(6, "sei_diff")),
                            ("Top adjusted", p.nlargest(6, "adjusted_sei"))):
            print(f"  {title} (60%+ of minutes): " + "; ".join(
                f"{x['name']} ({x['team']}) {x['sei']:.0f}->{x['adjusted_sei']:.0f}" for _, x in part.iterrows()))
        batches.append(rows)

    if not args.write:
        print("Nothing saved. Re-run with --write to save.")
        return
    for rows in batches:
        for i in range(0, len(rows), BATCH):
            save_batch(db, "player_stats", rows[i:i + BATCH], "id")
        print(f"Saved {len(rows)} rows for {rows[0]['calendar_year']}")


if __name__ == "__main__":
    main()
